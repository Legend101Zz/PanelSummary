import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, deleteAccount } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { DeleteAccountDialog, DeleteAccountField } from "./DeleteAccountDialog";
import { anotherModalOpen, confirmsDelete, deleteError, submitDelete } from "./deleteAccount";

const dialog = (more: { closing?: boolean } = {}) => renderToStaticMarkup(createElement(DeleteAccountDialog, { handle: "sample", refresh: async () => {}, onClose: () => undefined, ...more })).replace(/&#x27;/g, "'");

describe("DeleteAccountDialog", () => {
  it("asks the question, says what goes, and names the handle to type", () => {
    const h = dialog();
    expect(h).toMatch(/role="dialog"/);
    expect(h).toMatch(/<h2[^>]*>Delete your account\?<\/h2>/);
    for (const sentence of ACCOUNT.deleteBody) expect(h).toContain(sentence);
    expect(h).toContain("Type @sample to confirm");
    expect(h).toMatch(/<label[^>]*>Type @sample to confirm<\/label>/);
  });

  it("is described by all three paragraphs, so a screen reader reads them with the dialog's name", () => {
    const h = dialog();
    const id = h.match(/<section[^>]*role="dialog"[^>]*aria-describedby="([^"]+)"/)?.[1] ?? h.match(/<section[^>]*aria-describedby="([^"]+)"[^>]*role="dialog"/)?.[1];
    expect(id).toBeTruthy();
    const from = h.indexOf(`<div id="${id}"`);
    const described = h.slice(from, h.indexOf("<form", from));
    expect(from).toBeGreaterThan(-1);
    for (const sentence of ACCOUNT.deleteBody) expect(described).toContain(sentence);
  });

  it("sets what stays apart: the second paragraph, and only it, is in a note", () => {
    const [first, second, third] = ACCOUNT.deleteBody;
    const h = dialog();
    const note = h.match(/<div class="[^"]*_note_[^"]*"[^>]*>[\s\S]*?<\/div><\/div><\/div>/)?.[0] ?? "";
    expect(note).toContain(second);
    expect(note).not.toContain(first);
    expect(note).not.toContain(third);
  });

  it("takes no input while it is leaving (the same exit as the other dialogs)", () => {
    const h = dialog({ closing: true });
    expect(h).toMatch(/<section[^>]*data-closing=""[^>]*inert=""/);
  });

  it("has Cancel and the danger button, and the danger button is off until the handle is typed", () => {
    const h = dialog();
    expect(h).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Cancel<\/span><\/button>/);
    expect(h).toMatch(/<button[^>]*aria-disabled="true"[^>]*>(?:(?!<\/button>).)*<span>Delete my account<\/span>/);
    // nothing on the dialog is the orange main action: it is a place to turn back from
    expect(h).not.toMatch(/<button[^>]*primary/);
  });

  it("the field is a plain text field with no help from the keyboard", () => {
    const input = dialog().match(/<input[^>]*>/)?.[0] ?? "";
    expect(input).toContain('autoCapitalize="none"');
    expect(input).toContain('spellCheck="false"');
    expect(input).toContain('autoComplete="off"');
  });
});

describe("DeleteAccountDialog while the server is asked", () => {
  it("keeps focus in its field: the field is read-only while it works, never off", () => {
    const input = (busy: boolean) => renderToStaticMarkup(createElement(DeleteAccountField, { id: "f", value: "sample", busy, onChange: () => undefined })).match(/<input[^>]*>/)?.[0] ?? "";
    expect(input(true)).toMatch(/ readOnly=""/);
    expect(input(true)).not.toMatch(/ disabled/);
    expect(input(false)).not.toMatch(/ readOnly| disabled/);
  });
});

describe("confirmsDelete", () => {
  it("is true for the handle with or without the @, in any case, with stray spaces", () => {
    for (const typed of ["sample", "@sample", "  @Sample ", "SAMPLE"]) expect(confirmsDelete(typed, "sample"), typed).toBe(true);
  });
  it("is false for anything else, and for an empty handle", () => {
    for (const typed of ["", "@", "sampl", "sample2", "@@sample", "other"]) expect(confirmsDelete(typed, "sample"), typed).toBe(false);
    expect(confirmsDelete("", "")).toBe(false);
  });
});

describe("deleteError", () => {
  it("shows the server's own sentence for a refusal it explains (the owner account, a handle that does not match)", () => {
    expect(deleteError(new ApiError("The owner account can't be deleted here.", 409))).toBe("The owner account can't be deleted here.");
    expect(deleteError(new ApiError("Type your handle to confirm.", 422))).toBe("Type your handle to confirm.");
  });
  it("does not say it failed when the account may be gone: no answer, an error of 500 or more, or an answer that could not be read", () => {
    for (const e of [
      new ApiError("Can't reach PanelSummary. Try again in a minute.", 0),
      new ApiError("The server answered 500", 500),
      new ApiError("The server answered 502", 502),
      new ApiError("The server answered 504", 504),
      // not an ApiError: only a 2xx answer with a body that could not be read throws one, so the deletion was done
      new SyntaxError("Unexpected token <"),
      new Error("x"),
      "nope",
    ]) {
      expect(deleteError(e), String(e)).toBe("We could not tell whether your account was deleted. Load this page again: if you are still signed in, your account is still there. Some of your books may already be gone.");
    }
  });
  it("signed out (401): the first press may have worked, or the session ended; signing in again is what tells", () => {
    expect(deleteError(new ApiError("Sign in first.", 401))).toBe("You are signed out, so we could not tell whether your account was deleted. Sign in again: if your books are still there, it was not deleted. If you are asked to choose a handle, it was deleted, and this is a new account.");
  });
  it("is one plain sentence for anything else", () => {
    for (const e of [new ApiError("The server answered 409", 409), new ApiError("Not Found", 404), new ApiError("Too many requests", 429)]) {
      expect(deleteError(e)).toBe("Deleting did not work. Try again.");
    }
  });
});

describe("anotherModalOpen: the dialogs have no stack", () => {
  it("asks the page for an account dialog", () => {
    const q = vi.fn((s: string) => (s.startsWith("[data-account-modal]") ? ({} as Element) : null));
    expect(anotherModalOpen({ querySelector: q as unknown as Document["querySelector"] })).toBe(true);
    expect(anotherModalOpen({ querySelector: (() => null) as unknown as Document["querySelector"] })).toBe(false);
  });
  it("does not count a dialog that is leaving", () => {
    const q = vi.fn((_s: string) => null);
    anotherModalOpen({ querySelector: q as unknown as Document["querySelector"] });
    expect(q).toHaveBeenCalledWith("[data-account-modal]:not([data-closing])");
  });
});

describe("deleteAccount", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("posts the handle to /auth/delete with the session", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(deleteAccount("sample")).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_URL}/auth/delete`);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(JSON.parse(String(init.body))).toEqual({ handle: "sample" });
  });
  it("throws the server's refusal with its status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "The owner account can't be deleted here." }), { status: 409, headers: { "content-type": "application/json" } })));
    await expect(deleteAccount("sample_owner")).rejects.toMatchObject({ status: 409, message: "The owner account can't be deleted here." });
  });
});

describe("a deletion answered 200 with a body that cannot be read", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reads as unclear", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    await expect(deleteAccount("sample").then(() => "deleted", deleteError)).resolves.toBe(ACCOUNT.deleteUnclear);
  });
});

describe("a deletion that is not answered in its 120 seconds", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("reads as unclear, never as 'did not work'", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new Error("aborted"))))),
    );
    const said = deleteAccount("sample").then(() => "deleted", deleteError);
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(said).resolves.toBe(ACCOUNT.deleteUnclear);
  });
});

describe("submitDelete: the server is sent what was typed, so its own handle check is a real check (final review m-7)", () => {
  it("sends the typed text, not the handle prop", async () => {
    const send = vi.fn(async (_typed: string) => undefined);
    await submitDelete("  @Sample ", "sample", send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("  @Sample ");
  });
  it("sends nothing when the typed text does not confirm", async () => {
    const send = vi.fn(async (_typed: string) => undefined);
    await submitDelete("other", "sample", send);
    expect(send).not.toHaveBeenCalled();
  });
});
