import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCOUNT } from "@/lib/words";
import { RESERVED_HANDLES, cleanHandle, formatHandleDate, handleProblem } from "./handle";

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

describe("cleanHandle (normalize_handle)", () => {
  it("strips, drops one leading @ and lowercases", () => {
    expect(cleanHandle(" @Sample ")).toBe("sample");
    expect(cleanHandle("@@a")).toBe("@a");
    expect(cleanHandle("  Sample_Owner")).toBe("sample_owner");
    expect(cleanHandle("@")).toBe("");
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

describe("drift guard: the same rules as backend/app/accounts.py", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(resolve(here, "../../../backend/app/accounts.py"), "utf8");

  it("has the same reserved words", () => {
    const block = /RESERVED_HANDLES\s*=\s*frozenset\(\s*\{([\s\S]*?)\}\s*\)/.exec(source);
    expect(block, "RESERVED_HANDLES block not found").not.toBeNull();
    const words = [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(words.length).toBeGreaterThan(20);
    expect([...RESERVED_HANDLES].sort()).toEqual([...new Set(words)].sort());
  });

  it("has the same two sentences", () => {
    const sentence = (name: string) => new RegExp(`${name}\\s*=\\s*"([^"]+)"`).exec(source)?.[1];
    expect(sentence("_LENGTH_SENTENCE")).toBe(ACCOUNT.handleLength);
    expect(sentence("_UNAVAILABLE_SENTENCE")).toBe(ACCOUNT.handleUnavailable);
  });

  it("has the same pattern", () => {
    expect(/_HANDLE\s*=\s*re\.compile\(r"\[a-z0-9_\]\{3,20\}"\)/.test(source)).toBe(true);
  });
});
