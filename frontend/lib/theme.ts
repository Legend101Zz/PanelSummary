// Theme: Light, Dark or "Use the system setting" (the default).
// The choice is stored per viewer in localStorage ('ps-theme') and applied as data-theme on <html>.
// "system" means no attribute: tokens.css follows prefers-color-scheme then.
// The reader follows the theme like the rest of the app. Only the PDF viewer ignores it (it always uses the night values).

export type ThemePref = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_KEY = "ps-theme";
export const THEME_EVENT = "ps-theme-change";
export const THEME_PREFS: readonly ThemePref[] = ["light", "dark", "system"];

/** Anything that is not "light" or "dark" means "system". */
export function parseTheme(value: unknown): ThemePref {
  return value === "light" || value === "dark" ? value : "system";
}

/** What the viewer sees: an explicit choice wins, otherwise the system setting. */
export function resolveTheme(pref: ThemePref, systemDark: boolean): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  return systemDark ? "dark" : "light";
}

/** The header button switches between Light and Dark. It always stores an explicit choice. */
export function toggleTheme(pref: ThemePref, systemDark: boolean): ThemePref {
  return resolveTheme(pref, systemDark) === "dark" ? "light" : "dark";
}

/** The attribute value for <html>, or null (remove the attribute) for "system". */
export function themeAttribute(pref: ThemePref): "light" | "dark" | null {
  return pref === "system" ? null : pref;
}

export function readTheme(storage?: Pick<Storage, "getItem"> | null): ThemePref {
  try {
    const s = storage === undefined ? (typeof localStorage === "undefined" ? null : localStorage) : storage;
    return parseTheme(s ? s.getItem(THEME_KEY) : null);
  } catch {
    return "system";
  }
}

export function writeTheme(pref: ThemePref, storage?: Pick<Storage, "setItem" | "removeItem"> | null): void {
  try {
    const s = storage === undefined ? (typeof localStorage === "undefined" ? null : localStorage) : storage;
    if (!s) return;
    if (pref === "system") s.removeItem(THEME_KEY);
    else s.setItem(THEME_KEY, pref);
  } catch {
    /* storage can be blocked: the choice then lasts until the page closes */
  }
}

/** The two papers, as the browser bar shows them. They match --app-paper in tokens.css. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { light: "#F4EFE3", dark: "#0E1424" };
export const THEME_COLOR_ID = "ps-theme-color";

/**
 * The browser bar follows an explicit choice. Light or Dark puts one theme-color meta FIRST in <head>
 * (the first matching meta wins, so it beats the two media-query metas of the layout). System removes it,
 * and the media-query metas follow the system setting again. Pass null for "no document".
 */
export function applyThemeColor(pref: ThemePref, doc?: Document | null): void {
  const d = doc === undefined ? (typeof document === "undefined" ? null : document) : doc;
  if (!d) return;
  const existing = d.getElementById(THEME_COLOR_ID);
  if (pref === "system") {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.setAttribute("content", THEME_COLORS[pref]);
    return;
  }
  const meta = d.createElement("meta");
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("id", THEME_COLOR_ID);
  meta.setAttribute("content", THEME_COLORS[pref]);
  d.head.insertBefore(meta, d.head.firstChild);
}

/** True when the first theme-color meta of the head is not the one the choice needs (a client move can make Next.js rebuild them). */
export function themeColorStale(pref: ThemePref, first: { id: string; content: string } | null): boolean {
  if (pref === "system") return first?.id === THEME_COLOR_ID;
  return !first || first.id !== THEME_COLOR_ID || first.content !== THEME_COLORS[pref];
}

/**
 * Another tab changed the theme (or cleared storage): this tab shows the stored theme at once, with no reveal and no swing.
 * Without it this tab would keep the old theme while the stored choice, which the lamp's name and the browser bar read, is the new one.
 */
export function followStoredTheme(e: { key: string | null }, apply: (pref: ThemePref) => void = applyTheme, read: () => ThemePref = readTheme): void {
  if (e.key === null || e.key === THEME_KEY) apply(read());
}

/**
 * The theme stays in step on every page; the root layout mounts this once (ThemeColorKeeper). Returns the stop function.
 * - Another tab's choice: ONE `storage` listener for the tab follows it (followStoredTheme), whatever page is open, with a lamp or
 *   Settings on it or not.
 * - The browser bar: Next.js rebuilds the theme-color metas of <head> on a client move to another page, and drops ours. This watches
 *   the head and puts the choice's meta back in front, so the browser bar keeps the chosen colour on every page. It does nothing
 *   while the choice is System and ours is not in the head.
 */
export function keepThemeColor(): () => void {
  if (typeof document === "undefined") return () => undefined;
  const win = typeof window === "undefined" ? null : window;
  const follow = (e: StorageEvent) => followStoredTheme(e);
  win?.addEventListener("storage", follow);
  let watch: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    const fix = () => {
      const el = document.head.querySelector('meta[name="theme-color"]');
      const pref = readTheme();
      if (!themeColorStale(pref, el ? { id: el.id, content: el.getAttribute("content") ?? "" } : null)) return;
      document.getElementById(THEME_COLOR_ID)?.remove();
      applyThemeColor(pref);
    };
    watch = new MutationObserver(fix);
    watch.observe(document.head, { childList: true });
    fix();
  }
  return () => {
    win?.removeEventListener("storage", follow);
    watch?.disconnect();
  };
}

export function applyTheme(pref: ThemePref, root?: Pick<HTMLElement, "setAttribute" | "removeAttribute">): void {
  const el = root ?? (typeof document === "undefined" ? null : document.documentElement);
  if (!el) return;
  const attr = themeAttribute(pref);
  if (attr) el.setAttribute("data-theme", attr);
  else el.removeAttribute("data-theme");
  applyThemeColor(pref);
}

/**
 * The blocking script for <head> of the root layout. It runs before the first paint, so the
 * page never flashes the wrong theme, and the browser bar has the chosen colour from the start.
 * Keep it tiny and keep the try/catch: storage can throw. The attribute is set first, so a
 * failure in the meta part never costs the theme.
 */
export const THEME_SCRIPT =
  `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);` +
  `var m=document.createElement("meta");m.setAttribute("name","theme-color");m.setAttribute("id","${THEME_COLOR_ID}");` +
  `m.setAttribute("content",t==="dark"?"${THEME_COLORS.dark}":"${THEME_COLORS.light}");document.head.insertBefore(m,document.head.firstChild)}}catch(e){}`;
