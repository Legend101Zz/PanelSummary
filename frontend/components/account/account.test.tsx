import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { API_URL, signInUrl, type MeUser } from "@/lib/api";
import { FEATURES, type Features } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import { SIGN_IN } from "@/lib/words";

vi.mock("next/navigation", () => ({ usePathname: () => "/shelf" }));

import { SideRail } from "@/components/shell/SideRail";
import { Modal } from "./Modal";
import { SignInDialog } from "./SignInDialog";
import { SignInNoticeBox } from "./SignInNotice";
import { SignInProvider, useSignIn } from "./SignInProvider";

const reader: MeUser = {
  id: "u1",
  name: "Sample Reader",
  handle: "sample",
  email: "reader@example.test",
  role: "member",
  default_visibility: "private",
  welcomed: true,
  handle_can_change_on: null,
};
const base: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };
const rail = (me: Partial<MeState>, features: Features = FEATURES) =>
  renderToStaticMarkup(createElement(MeContext.Provider, { value: { ...base, ...me } }, createElement(SideRail, { features })));

describe("the rail foot", () => {
  it("shows who is signed in: the initial, the name and the handle", () => {
    const out = rail({ user: reader });
    expect(out).toContain("Sample Reader");
    expect(out).toContain("@sample");
    expect(out).toMatch(/aria-hidden="true"[^>]*>S<\/div>/);
    expect(out).not.toContain("Read as a guest");
  });

  it("shows a guest the sentence and the Sign in button when anyone may sign in", () => {
    const out = rail({});
    expect(out).toContain(">Read as a guest. Sign in to save manga.</p>"); // making is closed: a guest is not asked to sign in for it
    expect(rail({ making: "open" })).toContain(">Read as a guest. Sign in to save manga or make your own.</p>");
    expect(out).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Sign in<\/span><\/button>/);
    expect(out).not.toContain("@sample");
  });

  it("shows no sign-in text at all to a guest while only the owner may sign in", () => {
    const out = rail({ signup: "owner" });
    expect(out).not.toMatch(/sign[- ]in/i);
    expect(out).not.toContain("guest");
    expect(out).toContain("PanelSummary v0.4");
  });

  it("shows nothing about people while loading, and when the server did not answer", () => {
    for (const status of ["loading", "offline"] as const) {
      // even with leftovers of an earlier answer: offline means we do not know who this is
      const out = rail({ status, signup: "open", google: true, user: null });
      expect(out, status).not.toMatch(/sign[- ]in/i);
      expect(out, status).not.toContain("guest");
    }
    const out = rail({ status: "offline", user: reader });
    expect(out).not.toContain("@sample");
  });

  it("shows no guest controls where sign-in is not set up, and nothing when accounts are off", () => {
    expect(rail({ google: false })).not.toMatch(/sign[- ]in/i);
    expect(rail({ user: reader }, { ...FEATURES, accounts: false })).not.toContain("@sample");
    expect(rail({}, { ...FEATURES, accounts: false })).not.toMatch(/sign[- ]in/i);
  });
});

describe("the sign-in dialog", () => {
  const out = renderToStaticMarkup(createElement(SignInDialog, { next: "/books/a?edition=&page=3", onClose: () => {} }));

  it("is a modal dialog named Sign in, with a Close button", () => {
    expect(out).toMatch(/<section[^>]*role="dialog"/);
    expect(out).toContain('aria-modal="true"');
    expect(out).toContain('aria-label="Sign in"');
    expect(out).toMatch(/<button[^>]*aria-label="Close"/);
    expect(out).toMatch(/<div class="[^"]*scrim[^"]*" aria-hidden="true">/);
  });

  it("says the words, exactly", () => {
    expect(out).toContain("Sign in to keep your shelf");
    expect(out).toContain("Sign in to keep your own shelf of manga.");
    expect(out).toContain("Continue with Google");
    expect(out).toContain("We keep your Google name, email address, photo address and account id. We never post to your Google account.");
    expect(out).toContain("HI!");
  });

  it("links the Privacy page after the small print", () => {
    expect(out).toMatch(/<a [^>]*href="\/privacy"[^>]*>(?:(?!<\/a>).)*Privacy/);
    expect(out.indexOf('href="/privacy"')).toBeGreaterThan(out.indexOf("We never post to your Google account."));
  });

  it("has a Google link, not a script, that goes to the API with the page to come back to", () => {
    const m = out.match(/<a [^>]*class="[^"]*gbtn[^"]*"[^>]*>/);
    expect(m).toBeTruthy();
    const href = /href="([^"]+)"/.exec(m![0])![1].replace(/&amp;/g, "&");
    expect(href.startsWith(`${API_URL}/auth/google/start?next=`)).toBe(true);
    expect(href).toBe(signInUrl("/books/a?edition=&page=3"));
    expect(href).toContain(encodeURIComponent("/books/a?edition=&page=3"));
    expect(out).not.toMatch(/onclick|javascript:/i);
  });

  it("uses the official G mark unchanged", () => {
    for (const fill of ["#EA4335", "#4285F4", "#FBBC05", "#34A853"]) expect(out).toContain(`fill="${fill}"`);
    expect(out).toContain('viewBox="0 0 48 48"');
  });

  it("does not promise free pages", () => {
    expect(out).not.toContain("10 free");
    expect(out).not.toMatch(/free manga/i);
    expect(Object.values(SIGN_IN).join(" ")).not.toMatch(/free/i);
  });
});

describe("the sign-in dialog when making is open", () => {
  const dialog = (me: Partial<MeState>) => renderToStaticMarkup(createElement(MeContext.Provider, { value: { ...base, ...me } }, createElement(SignInDialog, { next: "/upload", onClose: () => {} })));

  it("says what a member can do and the free pages, as the one bold line", () => {
    const html = dialog({ making: "open" });
    expect(html).toMatch(/<h2[^>]*>Sign in to make your own manga<\/h2>/);
    expect(html).toContain("Sign in to save manga to your shelf and make your own. <b>You get 10 free manga pages.</b>");
    expect(html).not.toMatch(/\b[Ss]hare\b/); // that needs no account
  });
  it("keeps today's words while making is closed, while we ask, and when the server did not answer: no free pages are promised", () => {
    for (const me of [{ making: "owner" as const }, { status: "loading" as const, making: "open" as const }, { status: "offline" as const, making: "open" as const }]) {
      const html = dialog(me);
      expect(html).toContain("Sign in to keep your shelf");
      expect(html).toContain("Sign in to keep your own shelf of manga.");
      expect(html).not.toMatch(/free/i);
    }
  });
});

describe("a dialog that is leaving", () => {
  const modal = (closing: boolean) => renderToStaticMarkup(createElement(Modal, { label: "Sign in", onClose: () => {}, closing, children: createElement("p", null, "x") }));

  it("is hidden from a screen reader, takes no input and is marked as closing, yet is still the dialog", () => {
    const out = modal(true);
    expect(out).toMatch(/<section[^>]*role="dialog"/);
    expect(out).toMatch(/<section[^>]*data-closing=""/);
    expect(out).toMatch(/<section[^>]*aria-hidden="true"/);
    expect(out).toMatch(/<section[^>]*inert=""/);
    // a dialog that is leaving no longer claims to be modal (VoiceOver must not keep the page hidden while focus goes back to it)
    expect(out).not.toMatch(/<section[^>]*aria-modal/);
    expect(out).toMatch(/<div class="[^"]*scrim[^"]*"[^>]*data-closing=""/);
  });

  it("while it stays open it has none of those", () => {
    for (const out of [modal(false), renderToStaticMarkup(createElement(Modal, { label: "Sign in", onClose: () => {}, children: createElement("p", null, "x") }))]) {
      expect(out).not.toContain("data-closing");
      expect(out).not.toContain("inert");
      expect(out).not.toMatch(/<section[^>]*aria-hidden/);
      expect(out).toMatch(/<section[^>]*aria-modal="true"/);
    }
  });
});

describe("the notice after a sign-in that did not finish", () => {
  it("says the closed words", () => {
    const out = renderToStaticMarkup(createElement(SignInNoticeBox, { result: "closed", onClose: () => {} }));
    expect(out).toContain("Sign-in for everyone opens soon.");
    expect(out).toMatch(/aria-label="Close"/);
  });
  it("says the failed words", () => {
    const out = renderToStaticMarkup(createElement(SignInNoticeBox, { result: "failed", onClose: () => {} }));
    expect(out).toContain("Sign-in did not work. Try again.");
  });
});

describe("the provider", () => {
  it("renders only its children at first (no dialog is made on the server)", () => {
    const Probe = (): ReactNode => createElement("p", null, "page");
    expect(renderToStaticMarkup(createElement(SignInProvider, null, createElement(Probe)))).toBe("<p>page</p>");
  });
  it("gives useSignIn the provider's own open function, not the do-nothing one a page gets without a provider", () => {
    const seen: { without?: () => void; within?: () => void } = {};
    const Without = (): ReactNode => {
      seen.without = useSignIn().open;
      return null;
    };
    const Within = (): ReactNode => {
      seen.within = useSignIn().open;
      return null;
    };
    renderToStaticMarkup(createElement(Without));
    renderToStaticMarkup(createElement(SignInProvider, null, createElement(Within)));
    expect(typeof seen.without).toBe("function");
    expect(typeof seen.within).toBe("function");
    expect(seen.within).not.toBe(seen.without);
  });
  it("useSignIn().open does nothing without a provider", () => {
    let control: { open: () => void } | null = null;
    const Probe = (): ReactNode => {
      control = useSignIn();
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    expect(() => (control as unknown as { open: () => void }).open()).not.toThrow();
  });
});
