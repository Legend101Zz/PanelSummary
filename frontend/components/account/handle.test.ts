import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCOUNT, handleChangeAgain } from "@/lib/words";
import { HANDLE_PATTERN, RESERVED_HANDLES, cleanHandle, formatHandleDate, handleFieldFollows, handleProblem, shouldAskHandle } from "./handle";

describe("handleProblem (the server's table, test_handle_rules)", () => {
  it("refuses a handle that is too short, too long or has other characters", () => {
    for (const bad of ["ab", "a".repeat(21), "Has Space", "naïve", "", "UPPER"]) expect(handleProblem(bad), bad).toBe(ACCOUNT.handleLength);
    expect(ACCOUNT.handleLength).toBe("A handle has 3 to 20 characters: letters a to z, numbers and _.");
  });

  it("refuses a reserved word with the other sentence", () => {
    expect(handleProblem("admin")).toBe("This handle is not available.");
    expect(handleProblem("owner")).toBe(handleProblem("support"));
    expect(handleProblem("owner")).toBe(ACCOUNT.handleUnavailable);
    // none of them can be taken ("me" is too short, so it gets the length sentence first, as on the server)
    for (const word of RESERVED_HANDLES) expect(handleProblem(word), word).toBe(word.length < 3 ? ACCOUNT.handleLength : ACCOUNT.handleUnavailable);
    for (const word of ["null", "undefined", "signin", "signout", "login", "privacy", "staff", "moderator", "system", "root", "panel_summary", "guest", "anonymous", "public", "private", "share", "saved", "make", "shelf", "read", "new", "mod", "team", "official", "account", "signup", "logout"]) {
      expect(handleProblem(word), word).toBe(ACCOUNT.handleUnavailable);
    }
  });

  it("takes a good handle", () => {
    expect(RESERVED_HANDLES.has("reader")).toBe(false);
    expect(RESERVED_HANDLES.has("sample")).toBe(false);
    expect(RESERVED_HANDLES.has("sample_owner")).toBe(false);
    for (const ok of ["reader", "sample", "sample_owner", "sample_1", "a".repeat(20), "abc"]) expect(handleProblem(ok), ok).toBeNull();
  });

  it("does not let a trailing newline through (Python's $ would)", () => {
    expect(handleProblem("sample\n")).toBe(ACCOUNT.handleLength);
  });
});

describe("handleFieldFollows (Settings' handle field and the server's handle)", () => {
  const open = { locked: false };
  it("follows the server when the field still holds the handle it got last time (the first-sign-in dialog saved a new one)", () => {
    expect(handleFieldFollows({ typed: "old_name", known: "old_name", server: "new_name", ...open })).toBe("new_name");
    // the same handle written another way is still "untouched"
    expect(handleFieldFollows({ typed: " @Old_Name ", known: "old_name", server: "new_name", ...open })).toBe("new_name");
  });
  it("keeps what the person typed", () => {
    expect(handleFieldFollows({ typed: "my_own", known: "old_name", server: "new_name", ...open })).toBeNull();
  });
  it("does nothing when the server's handle did not change", () => {
    expect(handleFieldFollows({ typed: "old_name", known: "old_name", server: "old_name", ...open })).toBeNull();
    expect(handleFieldFollows({ typed: "my_own", known: "old_name", server: "old_name", ...open })).toBeNull();
  });
  it("leaves the field as it is after the person's own save (the field already holds the new handle)", () => {
    expect(handleFieldFollows({ typed: "new_name", known: "old_name", server: "new_name", ...open })).toBeNull();
  });
  it("while the 30-day wait is on, the field shows the server's handle and never keeps unsaved text", () => {
    expect(handleFieldFollows({ typed: "unsaved", known: "old_name", server: "new_name", locked: true })).toBe("new_name");
    expect(handleFieldFollows({ typed: "unsaved", known: "new_name", server: "new_name", locked: true })).toBe("new_name");
    expect(handleFieldFollows({ typed: "new_name", known: "new_name", server: "new_name", locked: true })).toBeNull();
  });
});

describe("cleanHandle (normalize_handle)", () => {
  it("strips, drops one leading @ and lowercases", () => {
    expect(cleanHandle(" @Sample ")).toBe("sample");
    expect(cleanHandle("@@a")).toBe("@a");
    expect(cleanHandle("  Sample_Owner")).toBe("sample_owner");
    expect(cleanHandle("@")).toBe("");
  });

  it("strips exactly what Python's str.strip() strips (the characters str.isspace() is true for), no more, no less", () => {
    // Python also strips these; JS trim() does not strip the first two groups' \x1c-\x1f and \x85
    for (const c of ["\x1c", "\x1d", "\x1e", "\x1f", "\x85", "\xa0", "\u1680", "\u2000", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\t", "\n", "\v", "\f", "\r", " "]) {
      expect(cleanHandle(`${c}abc${c}`), JSON.stringify(c)).toBe("abc");
      expect(cleanHandle(`${c}@Abc`), JSON.stringify(c)).toBe("abc");
    }
    // JS trim() strips the byte order mark, Python does not: it stays, and the handle is refused
    expect(cleanHandle("\ufeffabc")).toBe("\ufeffabc");
    expect(handleProblem(cleanHandle("\ufeffabc"))).toBe(ACCOUNT.handleLength);
    // zero width space is not whitespace to Python either
    expect(cleanHandle("\u200babc")).toBe("\u200babc");
    // only the outer edges: a space inside stays
    expect(cleanHandle(" a b ")).toBe("a b");
    // the @ comes off once, after the strip, and nothing is stripped again after it
    expect(cleanHandle("@ abc")).toBe(" abc");
  });
});

describe("formatHandleDate", () => {
  it("writes a calendar date as day, month name, year, whatever the time zone", () => {
    expect(formatHandleDate("2027-01-18")).toBe("18 January 2027");
    expect(formatHandleDate("2026-12-01")).toBe("1 December 2026");
    expect(formatHandleDate("2027-03-09")).toBe("9 March 2027");
  });
  it("gives null for something that is not a date", () => {
    expect(formatHandleDate("soon")).toBeNull();
    expect(formatHandleDate("2027-13-40")).toBeNull();
    expect(formatHandleDate(null)).toBeNull();
  });
});

describe("shouldAskHandle", () => {
  const user = { welcomed: false };
  it("asks once the server has answered and the person is not welcomed yet", () => {
    expect(shouldAskHandle("ready", user, false)).toBe(true);
  });
  it("does not ask for a welcomed person, a guest, an unknown state, or after it was closed on this page", () => {
    expect(shouldAskHandle("ready", { welcomed: true }, false)).toBe(false);
    expect(shouldAskHandle("ready", null, false)).toBe(false);
    expect(shouldAskHandle("loading", user, false)).toBe(false);
    expect(shouldAskHandle("offline", user, false)).toBe(false);
    expect(shouldAskHandle("ready", user, true)).toBe(false);
  });
});

describe("drift guard: the same rules as backend/app/accounts.py", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(resolve(here, "../../../backend/app/accounts.py"), "utf8");

  it("has the same reserved words (Python comment lines inside the set do not count)", () => {
    const block = /RESERVED_HANDLES\s*=\s*frozenset\(\s*\{([\s\S]*?)\}\s*\)/.exec(source);
    expect(block, "RESERVED_HANDLES block not found").not.toBeNull();
    const code = block![1].split("\n").map((line) => line.replace(/#.*$/, "")).join("\n");
    const words = [...code.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(words.length).toBeGreaterThan(20);
    expect([...RESERVED_HANDLES].sort()).toEqual([...new Set(words)].sort());
  });

  it("has the same two sentences", () => {
    const sentence = (name: string) => new RegExp(`${name}\\s*=\\s*"([^"]+)"`).exec(source)?.[1];
    expect(sentence("_LENGTH_SENTENCE")).toBe(ACCOUNT.handleLength);
    expect(sentence("_UNAVAILABLE_SENTENCE")).toBe(ACCOUNT.handleUnavailable);
  });

  it("has the same pattern, read from the server's regex text", () => {
    const pattern = /_HANDLE\s*=\s*re\.compile\(r"([^"]+)"\)/.exec(source)?.[1];
    expect(pattern, "_HANDLE not found").toBeDefined();
    expect(HANDLE_PATTERN).toBe(pattern);
  });

  it("has the same cooldown sentence, with the date as a placeholder", () => {
    const body = /def _cooldown_sentence\([^)]*\)[^:]*:\s*return f"([^"]+)"/.exec(source)?.[1];
    expect(body, "_cooldown_sentence not found").toBeDefined();
    // the server writes the date as {day} {month name} {year}: three placeholders in a row
    const server = body!.replace(/\{[^}]+\} \{[^}]+\} \{[^}]+\}/, "<date>");
    expect(server).not.toMatch(/[{}]/);
    expect(handleChangeAgain("<date>")).toBe(server);
  });
});
