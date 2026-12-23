/**
 * A guard in front of the goals' tools: it stops candidates that nobody would draw, not hard ones. The worker is one
 * process that draws for everybody, and a word of thousands of letters, a page with the text of a chapter, or a cast name
 * that is a search pattern would keep it busy for minutes; the model gets a refusal in the style of the tools and repairs it.
 */
import type { GoalTool, GoalToolResult } from "@panelsummary/agent-runtime";
import type { ValidationIssue } from "@panelsummary/manga-render";

import { formatIssues, parseCandidate } from "./goals/common.js";
import { TERSE_REPAIR } from "./goals/manga-page.js";

/** Letters. The most in a saved answer of a real run: 29 and 143. */
export const LONGEST_WORD = 60;
export const LONGEST_TEXT = 300;
/** About twice the most in a saved answer: 232 letters and 5 texts in a panel, 479 and 13 on a page. */
const PANEL = { letters: 500, texts: 8 };
const PAGE = { letters: 1100, texts: 26 };
/** Without one of these five a pattern made from a word cannot grow without end. */
const PATTERN_SIGNS = /[+*?{|]/;

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => Boolean(one) && typeof one === "object") : [];
const start = (text: string): string => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}...` : text);

/** What there is too much of in these texts (their letters), or undefined. */
function tooFull(texts: readonly number[], limit: { letters: number; texts: number }): string | undefined {
  const letters = texts.reduce((sum, one) => sum + one, 0);
  if (letters > limit.letters) return `${letters} letters; the limit is ${limit.letters}`;
  return texts.length > limit.texts ? `${texts.length} texts; the limit is ${limit.texts}` : undefined;
}

/** The texts that a page letters. Its beats, sources and claim map are not drawn, and a prop's label has its own limit. */
function textIssues(page: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, path: string, message: string) => void issues.push({ code, severity: "error", path, message });
  const panels = records(page.panels).map((panel, index) => {
    const where = `panel ${typeof panel.id === "string" ? panel.id.slice(0, 20) : index + 1}`;
    const texts: number[] = [];
    records(panel.text).forEach((one, at) => {
      if (typeof one.text !== "string") return;
      // as it is drawn: one sign of a PDF can stand for up to three letters
      const words = one.text.replace(/[\uFB00-\uFB06]/g, (sign) => sign.normalize("NFKC")).trim().split(/\s+/);
      const text = words.join(" ");
      texts.push(text.length);
      if (text.length > LONGEST_TEXT) add("TEXT_TOO_LONG", `${where} text ${at}`, `${text.length} letters in one text; the limit is ${LONGEST_TEXT}. Cut it, or split it across panels.`);
      const long = words.find((word) => word.length > LONGEST_WORD);
      if (long) add("WORD_TOO_LONG", `${where} text ${at}`, `the word ${start(long)} has ${long.length} letters; the limit is ${LONGEST_WORD}. Write it shorter, or with spaces.`);
    });
    return { where, texts };
  });
  if (issues.length > 0) return issues; // a text that is too long makes its panel and its page too full as well
  for (const { where, texts } of panels) {
    const much = tooFull(texts, PANEL);
    if (much) add("PANEL_TOO_FULL", where, `this panel has ${much}. Cut text, join lines, or move some to another panel.`);
  }
  const much = tooFull(panels.flatMap((panel) => panel.texts), PAGE);
  if (much) add("PAGE_TOO_FULL", "page", `this page has ${much}. Cut text, or leave lines out.`);
  return issues;
}

/** Cast names, from whichever tool they come. The checks read a name that is no string as one, so this does too. */
function nameIssues(candidate: Record<string, unknown>): ValidationIssue[] {
  return records(candidate.cast).flatMap((member, index) => {
    const name = `${member.name ?? ""}`;
    if (!PATTERN_SIGNS.test(name)) return [];
    const path = `cast ${typeof member.id === "string" ? member.id.slice(0, 20) : index + 1}`;
    return [{ code: "NAME_SIGNS", severity: "error", path, message: `the name ${start(name)} has one of the signs + * ? { |. Write the name with letters only.` }];
  });
}

export function hardCandidateIssues(candidate: unknown): ValidationIssue[] {
  if (!candidate || typeof candidate !== "object") return [];
  const value = candidate as Record<string, unknown>;
  return [...textIssues(value), ...nameIssues(value)];
}

function refusal(tool: string, issues: readonly ValidationIssue[]): GoalToolResult {
  const preview = tool.startsWith("preview_");
  const again = tool.startsWith("revise_")
    ? `Nothing of this patch was taken. Fix every error and call ${tool} again with the complete corrected patch.`
    : `Fix every error and call ${preview ? tool : "the submit tool"} again with the complete corrected JSON.`;
  return {
    text: [
      preview ? `${issues.length} error(s) would block submission:` : `REJECTED: ${issues.length} error(s) must be fixed before this can be accepted.`,
      formatIssues(issues),
      again,
      ...(tool.endsWith("_page") ? [TERSE_REPAIR] : []),
    ].join("\n\n"),
    note: `errors=${issues.length} ${[...new Set(issues.map((issue) => issue.code))].join(",")}`,
  };
}

/** The same tools for the model, with the guard in front of each. */
export function guarded(tools: readonly GoalTool[]): GoalTool[] {
  return tools.map((tool) => ({
    ...tool,
    async execute(args, signal) {
      const parsed = parseCandidate(args);
      const issues = parsed.ok ? hardCandidateIssues(parsed.value) : []; // what cannot be read is the tool's to answer
      return issues.length > 0 ? refusal(tool.name, issues) : tool.execute(args, signal);
    },
  }));
}
