"use client";

// The React hook for the theme. The pure parts (and the blocking script) are in ./theme.ts,
// which server components can import.
import { useCallback, useSyncExternalStore } from "react";
import { THEME_EVENT, THEME_KEY, applyTheme, parseTheme, readTheme, resolveTheme, toggleTheme, writeTheme } from "./theme";
import type { ResolvedTheme, ThemePref } from "./theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Another tab changed the theme (or cleared storage): this tab shows the stored theme at once, with no reveal and no swing.
 * Without it the other tab's lamp would change its name while the page and the browser bar stayed on the old theme.
 */
export function followStoredTheme(e: { key: string | null }, apply: (pref: ThemePref) => void = applyTheme, read: () => ThemePref = readTheme): void {
  if (e.key === null || e.key === THEME_KEY) apply(read());
}

// One listener for the whole tab, however many components use the theme: the first to subscribe adds it, the last to leave removes it.
let followers = 0;
const follow = (e: StorageEvent) => followStoredTheme(e);

export function subscribeTheme(onChange: () => void): () => void {
  if (followers++ === 0) window.addEventListener("storage", follow);
  window.addEventListener("storage", onChange);
  window.addEventListener(THEME_EVENT, onChange);
  const mq = window.matchMedia ? window.matchMedia(DARK_QUERY) : null;
  mq?.addEventListener("change", onChange);
  return () => {
    if (--followers === 0) window.removeEventListener("storage", follow);
    window.removeEventListener("storage", onChange);
    window.removeEventListener(THEME_EVENT, onChange);
    mq?.removeEventListener("change", onChange);
  };
}

// One string snapshot: "<pref>|<systemDark 0 or 1>". A string keeps useSyncExternalStore stable.
function snapshot(): string {
  const dark = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(DARK_QUERY).matches : false;
  return `${readTheme()}|${dark ? 1 : 0}`;
}
const serverSnapshot = () => "system|0";

export interface ThemeState {
  /** What the viewer chose: light, dark or system. */
  pref: ThemePref;
  /** What is on screen now. */
  resolved: ResolvedTheme;
  setPref: (pref: ThemePref) => void;
  /** Switch between Light and Dark (the header button). */
  toggle: () => void;
}

export function useTheme(): ThemeState {
  const snap = useSyncExternalStore(subscribeTheme, snapshot, serverSnapshot);
  const [rawPref, rawDark] = snap.split("|");
  const pref = parseTheme(rawPref);
  const systemDark = rawDark === "1";
  const setPref = useCallback((next: ThemePref) => {
    writeTheme(next);
    applyTheme(next);
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);
  const toggle = useCallback(() => setPref(toggleTheme(pref, systemDark)), [pref, systemDark, setPref]);
  return { pref, resolved: resolveTheme(pref, systemDark), setPref, toggle };
}
