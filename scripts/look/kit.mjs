// Helpers that account-check.mjs and visitor-check.mjs share: the measuring of a screen, and the checks of a dialog.
// Each check function returns its checks as [passed, message] pairs; the calling script feeds them to its own check().

/** Text of the page as a reader sees it (hidden things are left out). */
export const pageText = (page) => page.evaluate(() => document.body.innerText);

/** How many of the elements `sel` names are on screen. */
export const visibleCount = (page, sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").length);

/**
 * One pass over a part of the page: sideways overflow, small targets, small text. `scope` is a CSS selector. `opts.labelLines` is a CSS
 * selector for lines that the design sets as 14 px labels although they run to five words or more (a byline, a spine's title): their text size is
 * not measured.
 */
export function audit(page, scope, opts = {}) {
  return page.evaluate(([scope, labelLines]) => {
    const root = document.querySelector(scope);
    if (!root) return { missing: true };
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const skip = (el) => !!el.closest("[aria-hidden=true],nextjs-portal,script,style");
    const text = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const targets = Array.from(root.querySelectorAll("a[href],button,[role=button],input:not([type=hidden]):not([type=radio]):not([type=checkbox]),label")).filter(
      (el) => visible(el) && !skip(el) && (el.tagName !== "LABEL" || !!el.querySelector("input[type=radio],input[type=checkbox]")),
    );
    const small = targets
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => Math.min(r.width, r.height) < 43.5)
      .map(({ el, r }) => `${(text(el) || el.getAttribute("aria-label") || el.tagName).slice(0, 28)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    const under = [];
    let seen = 0;
    for (const el of root.querySelectorAll("*")) {
      if (!visible(el) || skip(el) || (labelLines && el.closest(labelLines))) continue;
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (!own) continue;
      seen++;
      const words = own.split(/\s+/).length;
      const need = /[.!?]$/.test(own) || words >= 5 ? 16 : 14; // a sentence 16 px, a label 14 px
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < need - 0.01) under.push(`${fs}px (needs ${need}) "${own.slice(0, 40)}"`);
    }
    // A root that clips its sideways overflow (overflow-x: clip, as the book page, the 404 and the "opens soon" page do) hides what
    // lies beyond its box, so its scrollWidth proves nothing: decorative speed lines (aria-hidden) may run past it. What must
    // still fail is visible text or a control that is cut off, so for a clip root look at those: a descendant that is not
    // aria-hidden, has text of its own or is a control, and ends past the root's right edge (or starts before its left edge).
    // Two kinds are left out because the root's clip does not cut them: a fixed element (or one inside a fixed element), and one
    // inside a nested scroller (overflow-x auto or scroll) below the root, which scrolls what it holds. `rootWider` is the first
    // offender as "tag text" (the first 40 characters of its text), or false.
    let rootWider = false;
    if (getComputedStyle(root).overflowX === "clip") {
      const rr = root.getBoundingClientRect();
      const left = rr.left + root.clientLeft;
      const right = left + root.clientWidth;
      const isControl = (el) => el.matches("a[href],button,[role=button],input:not([type=hidden]),select,textarea,label");
      const hasText = (el) => Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
      const notCut = (el) => {
        for (let n = el; n && n !== root; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.position === "fixed") return true;
          if (n !== el && (cs.overflowX === "auto" || cs.overflowX === "scroll")) return true;
        }
        return false;
      };
      const offender = Array.from(root.querySelectorAll("*")).find((el) => {
        if (!visible(el) || skip(el) || !(isControl(el) || hasText(el)) || notCut(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > right + 1 || r.left < left - 1);
      });
      if (offender) rootWider = `${offender.tagName.toLowerCase()} ${(offender.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}`.trim();
    } else rootWider = root.scrollWidth > root.clientWidth + 1;
    return { missing: false, small, under, seen, targetCount: targets.length, pageWider: document.documentElement.scrollWidth > innerWidth, rootWider };
  }, [scope, opts.labelLines ?? null]);
}


/** The checks of one look at a screen: no sideways overflow, targets of 44 px, texts of 16 px (sentences) and 14 px (labels). `tag` names the screen. */
export async function lookChecks(page, scope, tag, opts = {}) {
  const a = await audit(page, scope, opts);
  if (a.missing) return [[false, `${tag}: ${scope} is not on the page`]];
  return [
    [!a.pageWider && !a.rootWider, `${tag}: no sideways overflow${typeof a.rootWider === "string" ? ` (cut off: ${a.rootWider})` : ""}`],
    [a.small.length === 0, `${tag}: ${a.targetCount} targets, all at least 44 px${a.small.length ? " (too small: " + a.small.join("; ") + ")" : ""}`],
    [a.under.length === 0, `${tag}: ${a.seen} texts, sentences at least 16 px and labels at least 14 px${a.under.length ? " (too small: " + a.under.join("; ") + ")" : ""}`],
  ];
}

/** A dialog is open: focus went in, Tab and Shift+Tab stay in. */
export async function focusInChecks(page, tag) {
  const inside = () => page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
  const out = [[await inside(), `${tag}: focus went into the dialog`]];
  const count = await page.evaluate(() => document.querySelectorAll("[role=dialog] :is(a[href],button:not([disabled]),input:not([disabled]))").length);
  let stays = true;
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press("Tab");
    if (!(await inside())) stays = false;
  }
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press("Shift+Tab");
    if (!(await inside())) stays = false;
  }
  out.push([stays, `${tag}: Tab and Shift+Tab stay inside the dialog (${count} controls)`]);
  return out;
}

/** After a dialog closed: nothing inert, the page scrolls again. */
export async function pageLiveChecks(page, tag) {
  const s = await page.evaluate(() => ({ dialogs: document.querySelectorAll("[role=dialog]").length, inert: document.querySelectorAll("[inert]").length, lock: document.documentElement.style.overflow }));
  return [[s.dialogs === 0 && s.inert === 0 && s.lock === "", `${tag}: the dialog is gone, nothing is inert, the page scrolls (dialogs ${s.dialogs}, inert ${s.inert}, overflow "${s.lock}")`]];
}

/**
 * The shelf's spines and its "Room for more" box. Returns the problems found (an empty list is a pass); `tag` names the screen.
 * Every visible spine title (`[data-part="title"]`) shows all its lines inside its box (no text is hidden past the end of it) and
 * either ends in "…" or is the volume's whole title (the start of the volume's accessible name, which holds the title first);
 * a "Room for more" box that is on screen is 120 to 260 px wide.
 */
export async function shelfChecks(page, tag) {
  return page.evaluate(async ([tag]) => {
    await document.fonts.ready;
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    const problems = [];
    let titles = 0;
    for (const el of document.querySelectorAll('[data-part="title"]')) {
      if (!visible(el)) continue;
      titles++;
      const text = (el.textContent ?? "").trim();
      const name = el.closest("[aria-label]")?.getAttribute("aria-label") ?? "";
      const whole = name.startsWith(text) && /^[,.]/.test(name.slice(text.length));
      const shown = `"${text}" (${el.clientWidth}x${el.clientHeight}, content ${el.scrollWidth}x${el.scrollHeight})`;
      if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) problems.push(`${tag}: a spine title is cut by its box: ${shown}`);
      if (!text.endsWith("…") && !whole) problems.push(`${tag}: a spine title is neither whole nor ends in "…": ${shown}`);
    }
    let rooms = 0;
    for (const el of document.querySelectorAll("*")) {
      if (el.children.length || (el.textContent ?? "").trim() !== "Room for more" || !visible(el)) continue;
      rooms++;
      const w = Math.round(el.getBoundingClientRect().width);
      if (w < 120 || w > 260) problems.push(`${tag}: the "Room for more" box is ${w} px wide (it should be 120 to 260)`);
    }
    return problems;
  }, [tag]);
}
