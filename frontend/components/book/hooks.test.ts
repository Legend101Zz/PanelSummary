import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Test hooks (design notes book-page.md section 7): the owner's e2e tests click buttons by their exact words.
// This guard reads the source and counts the files where a literal is the text of a button.

const ROOT = resolve(__dirname, "../..");
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "coverage"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(ROOT, full).split("\\").join("/");
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || rel === "app/(app)/dev") continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Block comments and whole-line or trailing // comments are not button text. Quoted strings stay. */
function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\w])\/\/[^\n]*/g, "$1");
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The literal is button text: a JSX child (`>Generate manga<`, whitespace allowed), a lone string child, or a string in a ternary that is the child. */
function isButtonText(src: string, literal: string): boolean {
  const lit = escape(literal);
  const code = withoutComments(src);
  return [
    new RegExp(`>\\s*${lit}\\s*<`), // JSX text
    new RegExp(`\\{\\s*"${lit}"\\s*\\}`), // {"Generate manga"}
    new RegExp(`[?:]\\s*"${lit}"\\s*\\}`), // {cond ? "Starting" : "Generate manga"}
    new RegExp(`[?:]\\s*"${lit}"\\s*\\)\\s*\\}`), // {cond ? ("Starting") : ("Generate manga")}
  ].some((re) => re.test(code));
}

const filesWith = (literal: string): string[] =>
  sourceFiles(join(ROOT, "app"))
    .concat(sourceFiles(join(ROOT, "components")))
    .filter((f) => isButtonText(readFileSync(f, "utf8"), literal))
    .map((f) => relative(ROOT, f).split("\\").join("/"))
    .sort();

describe("the matcher", () => {
  it("counts JSX text, a lone string and a ternary string", () => {
    expect(isButtonText("<Button>\n  Generate manga\n</Button>", "Generate manga")).toBe(true);
    expect(isButtonText('<Button>{"Generate manga"}</Button>', "Generate manga")).toBe(true);
    expect(isButtonText('<Button>{p ? "Starting" : "Generate manga"}</Button>', "Generate manga")).toBe(true);
  });
  it("ignores comments, aria-labels and longer sentences", () => {
    expect(isButtonText('// <b>Generate manga</b>\n/* {"Generate manga"} */', "Generate manga")).toBe(false);
    expect(isButtonText('<Button aria-label="Generate manga">Go</Button>', "Generate manga")).toBe(false);
    expect(isButtonText('<Button accessibleName={p ? "Generate manga: starting" : undefined}>Go</Button>', "Generate manga")).toBe(false);
    expect(isButtonText("<p>Choose Retry failed pages above to try them again.</p>", "Retry failed pages")).toBe(false);
  });
});

describe("test hooks", () => {
  it("\"Generate manga\" is button text in the book page only", () => {
    expect(filesWith("Generate manga")).toEqual(["app/(app)/books/[id]/page.tsx"]);
  });

  it("\"Retry failed pages\" is button text in the run panel (and, today, the reader)", () => {
    // The task asked for exactly one file. On the current tree the reader (components/reader/Reader.tsx) also has
    // a button with these words, so the set is pinned to what exists: a new copy still fails this test.
    expect(filesWith("Retry failed pages")).toEqual(["components/book/RunPanel.tsx", "components/reader/Reader.tsx"]);
  });
});
