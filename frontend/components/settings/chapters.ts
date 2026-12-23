import type { Features } from "@/lib/features";
import type { MeUser } from "@/lib/api";
import { isSiteOwner } from "@/lib/me";
import { ACCOUNT, MODEL_KEY, REPORTS } from "@/lib/words";

/** What the chapters need to know about the visitor: who is signed in, whether that person can make manga (the Drawing chapter is theirs), and whether they may use a model key of their own, or still have one in this browser that they may not use now. `keyLetGo`: the page held a key of somebody who is not signed in any more. */
export type ChaptersFor = { user: MeUser | null; canMake: boolean; ownKey?: boolean; keyLeft?: boolean; keyLetGo?: boolean };

export type SettingsChapterId = "reading" | "look" | "privacy" | "drawing" | "model" | "account" | "about" | "reports";

export interface SettingsChapter {
  id: SettingsChapterId;
  /** Two digits, counted from 01 in the order the chapters are listed. */
  number: string;
  title: string;
}

/**
 * The chapters of Settings, in order (design notes upload-reader-misc.md (c)). Privacy and Account belong to accounts:
 * Account is there whenever accounts are on (a guest finds sign-in there, and on a phone it is the way in), Privacy only for a signed-in person
 * (it is the default for the manga that person makes). Drawing is for the person who can make manga: with accounts on, nobody else
 * is offered it (a control a person cannot use is not shown).
 * "Model and key" (/settings#model) is for a member who can make manga: their free pages and whose key draws. The site owner has no free pages,
 * and their own models are under Drawing: they have the chapter only when they may use a key of their own (`mayUseOwnKey`).
 * Whoever still has a key in this browser that they may not use now has it too, to remove that key. And it stays when the person who typed a key
 * there is not signed in any more, to say why that key is gone.
 * Reports is the site owner's alone, and the last one: its list comes later than the page, and nothing stands under it that could move.
 * The screen draws a panel only for a chapter that has content today.
 */
export function settingsChapters(f: Features, me: ChaptersFor): SettingsChapter[] {
  const list: { id: SettingsChapterId; title: string }[] = [
    { id: "reading", title: "Reading" },
    { id: "look", title: "Look" },
    ...(f.accounts && me.user ? [{ id: "privacy" as const, title: ACCOUNT.privacyTitle }] : []),
    ...(!f.accounts || me.canMake ? [{ id: "drawing" as const, title: "Drawing" }] : []),
    ...(f.accounts && (me.keyLetGo || (me.user && (me.keyLeft || (me.canMake && (!isSiteOwner(me) || me.ownKey))))) ? [{ id: "model" as const, title: MODEL_KEY.title }] : []),
    ...(f.accounts ? [{ id: "account" as const, title: ACCOUNT.accountTitle }] : []),
    { id: "about", title: "About" },
    ...(f.accounts && isSiteOwner(me) ? [{ id: "reports" as const, title: REPORTS.title }] : []),
  ];
  return list.map((c, i) => ({ ...c, number: String(i + 1).padStart(2, "0") }));
}

/**
 * "Server status" and "Models for each step" (the sub-chapters of Drawing) are facts about the server: the owner role's
 * only. A member (who may make manga or not) and a guest never see them, and the server does not send them what they would show.
 */
export function showsServerFacts(me: ChaptersFor): boolean {
  return isSiteOwner(me);
}

/**
 * The chapters the screen draws: the ones in `built`, numbered again from 01 in the order shown, so a missing panel leaves no gap
 * in the numbers or the contents.
 */
export function shownChapters(f: Features, built: readonly SettingsChapterId[], me: ChaptersFor): SettingsChapter[] {
  return settingsChapters(f, me)
    .filter((c) => built.includes(c.id))
    .map((c, i) => ({ ...c, number: String(i + 1).padStart(2, "0") }));
}
