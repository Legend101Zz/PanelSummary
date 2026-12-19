import type { Features } from "@/lib/features";

export type SettingsChapterId = "reading" | "look" | "privacy" | "drawing" | "account" | "about";

export interface SettingsChapter {
  id: SettingsChapterId;
  /** Two digits, counted from 01 in the order the chapters are listed. */
  number: string;
  title: string;
}

/**
 * The chapters of Settings, in order (design notes upload-reader-misc.md (c)). Privacy and Account belong to accounts.
 * Step 3 inserts "Model and key" after Drawing. The screen draws a panel only for a chapter that has content today.
 */
export function settingsChapters(f: Features): SettingsChapter[] {
  const list: { id: SettingsChapterId; title: string }[] = [
    { id: "reading", title: "Reading" },
    { id: "look", title: "Look" },
    ...(f.accounts ? [{ id: "privacy" as const, title: "Privacy" }] : []),
    { id: "drawing", title: "Drawing" },
    ...(f.accounts ? [{ id: "account" as const, title: "Account" }] : []),
    { id: "about", title: "About" },
  ];
  return list.map((c, i) => ({ ...c, number: String(i + 1).padStart(2, "0") }));
}
