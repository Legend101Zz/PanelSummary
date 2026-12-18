// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md).
// Then: `node scripts/look/pickup-check.mjs <label> <bookId>[,<bookId>...] [--reduced] [--long] [--extras]` from the repo root.
// Env: LOOK_URL (default http://127.0.0.1:3100), LOOK_OUT (screenshots; default the temp dir).
//
// Picks each volume up on the shelf at 1440x900 and 390x844, light and dark, and checks: one dialog, the cover in view (also
// after scrolling down), scroll locked and the shell inert, focus on the first action, Tab stays in, at most one orange
// control, the slot kept, Esc / Put back / the scrim put it back with focus on the same spine. --long uses the 30-volume
// shelf in /dev/components (last row). Never presses Resume drawing / Generate manga / Retry failed pages: every request
// that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the run.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

const args = process.argv.slice(2);
const label = args[0] ?? "look";
const ids = (args[1] ?? "").split(",").filter(Boolean);
const reduced = args.includes("--reduced");
const long = args.includes("--long");
const extras = args.includes("--extras");
const WEB = process.env.LOOK_URL ?? "http://127.0.0.1:3100";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
const fail = (msg) => results.push("FAIL " + msg);
const ok = (msg) => results.push("ok   " + msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const sizes = [
  [1440, 900],
  [390, 844],
];

async function openPage(theme, w, h) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
  // nothing but GET and HEAD leaves the browser, to any host: the route is on the context before any page exists, so it
  // covers every page and frame from the first request
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${req.url()}`);
      fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
      return route.abort();
    }
    return route.continue();
  });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|404|mocked\d/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" });

/** Pick up the volume `id` (click, or focus + Enter when it is not on screen), wait for the cover to land. */
async function pickUp(page, id, how = "click") {
  const sel = `[data-vol="${id}"]`;
  if (how === "click") {
    await page.locator(sel).click();
  } else {
    await page.evaluate((s) => document.querySelector(s).focus({ preventScroll: true }), sel);
    await page.keyboard.press("Enter");
  }
  await page.waitForSelector('[role="dialog"]');
}

async function state(page) {
  return page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const cover = d?.querySelector("[data-fly]");
    const b = cover?.getBoundingClientRect();
    const active = document.activeElement;
    return {
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      cover: b ? { x: b.left, y: b.top, r: b.right, b: b.bottom } : null,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollY: window.scrollY,
      overflow: document.documentElement.style.overflow,
      shellInert: !!document.querySelector(".app-root")?.hasAttribute("inert"),
      activeInDialog: !!(d && d.contains(active)),
      activeText: active?.textContent?.trim().slice(0, 40) ?? null,
      activeVol: active?.getAttribute?.("data-vol") ?? null,
      activeStop: active?.getAttribute?.("data-stop") ?? null,
      hiddenFocusable: d
        ? Array.from(d.querySelectorAll('a[href], button, [tabindex]:not([tabindex="-1"])')).filter((el) => el.getClientRects().length === 0).length
        : 0,
      primaries: d ? Array.from(d.querySelectorAll("a, button")).filter((el) => getComputedStyle(el).backgroundColor === "rgb(242, 107, 29)").map((el) => el.textContent.trim()) : [],
      coverBg: cover ? getComputedStyle(cover).backgroundColor : null,
      slotHidden: null,
    };
  });
}

const inside = (s) => s.cover && s.cover.x >= 0 && s.cover.y >= 0 && s.cover.r <= s.vw + 0.5 && s.cover.b <= s.vh + 0.5;

for (const theme of ["light", "dark"]) {
  for (const [w, h] of sizes) {
    const { ctx, page, errors } = await openPage(theme, w, h);
    const tag = `${w}-${theme}${reduced ? "-reduced" : ""}`;
    if (long) {
      await page.goto(WEB + "/dev/components", { waitUntil: "networkidle" }).catch(() => {});
      await hideDev(page);
      await page.waitForTimeout(400);
      const lastId = await page.evaluate(() => {
        const all = Array.from(document.querySelectorAll("[data-vol^='mock']"));
        return all[all.length - 1]?.getAttribute("data-vol");
      });
      await page.locator(`[data-vol="${lastId}"]`).scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const y0 = await page.evaluate(() => window.scrollY);
      await pickUp(page, lastId, "click");
      await page.waitForTimeout(reduced ? 300 : 900);
      const s = await state(page);
      check(s.dialogs === 1, `${tag} long: one dialog`);
      check(inside(s), `${tag} long: last-row cover inside the viewport ${JSON.stringify(s.cover)}`);
      check(s.scrollY === y0, `${tag} long: page stayed still (scrollY ${y0} -> ${s.scrollY})`);
      // the wheel and the keyboard do not scroll the page behind
      await page.mouse.move(w / 2, h / 2);
      await page.mouse.wheel(0, 600);
      await page.keyboard.press("PageDown");
      await page.waitForTimeout(300);
      const yw = await page.evaluate(() => window.scrollY);
      check(yw === y0, `${tag} long: wheel and PageDown do not scroll the page (${y0} -> ${yw})`);
      const rail = await page.evaluate(() => {
        const nav = document.querySelector("nav");
        const r = nav?.getBoundingClientRect();
        return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width) } : null;
      });
      if (w > 820) check(rail && rail.bottom > 0 && rail.top < h, `${tag} long: the side rail stays in view behind the scrim ${JSON.stringify(rail)}`);
      await page.screenshot({ path: `${OUT}long-last-row-${tag}.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
      const after = await state(page);
      check(after.dialogs === 0 && after.activeVol === lastId, `${tag} long: Esc puts it back, focus on the same spine (${after.activeVol})`);
      check(after.scrollY === y0 && after.overflow === "" && !after.shellInert, `${tag} long: scroll unlocked, shell not inert, page still`);
      await page.screenshot({ path: `${OUT}long-after-${tag}.png` });
      check(errors.length === 0, `${tag} long: no console errors ${errors.join(" | ").slice(0, 300)}`);
      await ctx.close();
      continue;
    }

    await page.goto(WEB + "/", { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForSelector("[data-stop]");
    await hideDev(page);
    await page.waitForTimeout(500);

    for (const id of ids) {
      const slug = `${label}-${id.slice(0, 6)}-${tag}`;
      await page.evaluate(() => window.scrollTo(0, 0));
      // ---- 1. pick up at the top
      await page.locator(`[data-vol="${id}"]`).scrollIntoViewIfNeeded();
      const y0 = await page.evaluate(() => window.scrollY);
      await pickUp(page, id, "click");
      // script animations only (the flight); a CSS fade (the reduced-motion 180 ms fade) is a CSSAnimation
      const flying = await page.evaluate(() => (document.querySelector("[data-fly]")?.getAnimations() ?? []).filter((a) => !(a instanceof CSSAnimation)).length);
      const fades = await page.evaluate(() => (document.querySelector('[role="dialog"]')?.getAnimations({ subtree: true }) ?? []).filter((a) => a instanceof CSSAnimation).map((a) => a.animationName.replace(/^.*_/, "") + ":" + a.effect.getTiming().duration));
      if (reduced) check(fades.length > 0 && fades.every((f) => f.endsWith(":180")), `${slug}: reduced motion fades over 180 ms (${fades.join(", ")})`);
      check(reduced ? flying === 0 : flying >= 1, `${slug}: ${reduced ? "no flight with reduced motion" : "the cover flies"} (animations ${flying})`);
      if (!reduced && extras) {
        await page.waitForTimeout(230);
        await page.screenshot({ path: `${OUT}${slug}-midflight.png` });
      }
      await page.waitForTimeout(reduced ? 300 : 900);
      let s = await state(page);
      check(s.dialogs === 1, `${slug}: exactly one dialog`);
      check(inside(s), `${slug}: cover inside the viewport ${JSON.stringify(s.cover)}`);
      check(s.overflow === "hidden" && s.shellInert, `${slug}: scroll locked and the shell inert while out`);
      check(s.scrollY === y0, `${slug}: the page stayed still`);
      check(s.activeInDialog, `${slug}: focus moved to the first action ("${s.activeText}")`);
      check(s.hiddenFocusable === 0, `${slug}: nothing focusable is hidden in the dialog`);
      check(s.primaries.length <= 1, `${slug}: at most one orange control (${s.primaries.join(", ")})`);
      check(s.coverBg !== "rgb(242, 107, 29)", `${slug}: the cover is not orange (${s.coverBg})`);
      const slot = await page.evaluate((i) => {
        const el = document.querySelector(`[data-vol="${i}"]`);
        return el ? { vis: getComputedStyle(el).visibility, w: el.getBoundingClientRect().width } : null;
      }, id);
      check(slot && slot.vis === "hidden" && slot.w > 0, `${slug}: the slot stays reserved and empty (${JSON.stringify(slot)})`);
      const aria = await page.locator("body").ariaSnapshot();
      check((aria.match(/- dialog\b/g) ?? []).length === 1 && !/My shelf/.test(aria.split("- dialog")[0]), `${slug}: only the dialog is in the accessibility tree`);
      await page.screenshot({ path: `${OUT}${slug}.png` });

      // ---- 2. Tab and Shift+Tab stay inside
      let left = 0;
      for (let k = 0; k < 9; k++) {
        await page.keyboard.press(k < 6 ? "Tab" : "Shift+Tab");
        const inDialog = await page.evaluate(() => !!document.querySelector('[role="dialog"]')?.contains(document.activeElement));
        if (!inDialog) left++;
      }
      check(left === 0, `${slug}: Tab never leaves the dialog (${left} escapes in 9 presses)`);

      // ---- 3. Esc puts it back, focus on the same spine
      await page.keyboard.press("Escape");
      await page.waitForTimeout(reduced ? 150 : 700);
      s = await state(page);
      check(s.dialogs === 0, `${slug}: Esc closed the dialog`);
      check(s.activeVol === id, `${slug}: focus is back on the same spine (${s.activeVol})`);
      check(s.overflow === "" && !s.shellInert, `${slug}: scroll unlocked and the shell live again`);

      // ---- 4. after scrolling the page down first (keyboard pick-up when the spine is off screen)
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(200);
      const yb = await page.evaluate(() => window.scrollY);
      const onScreen = await page.evaluate((i) => {
        const r = document.querySelector(`[data-vol="${i}"]`).getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight;
      }, id);
      await pickUp(page, id, onScreen ? "click" : "key");
      await page.waitForTimeout(reduced ? 300 : 900);
      s = await state(page);
      check(inside(s), `${slug}: after scrolling down (y=${yb}), the cover is inside the viewport ${JSON.stringify(s.cover)}`);
      check(s.scrollY === yb, `${slug}: after scrolling down, the page stayed still`);
      if (extras) await page.screenshot({ path: `${OUT}${slug}-scrolled.png` });
      // put back with the button this time (a mouse)
      await page.getByRole("button", { name: "Put back" }).click();
      await page.waitForTimeout(reduced ? 150 : 700);
      s = await state(page);
      check(s.dialogs === 0 && s.scrollY === yb, `${slug}: Put back closes, the page is where it was`);
      check(s.activeVol === id, `${slug}: Put back returns focus to the spine (${s.activeVol})`);

      if (extras) {
        // a click on the scrim puts it back too
        await page.evaluate(() => window.scrollTo(0, 0));
        await pickUp(page, id, "click");
        await page.waitForTimeout(reduced ? 300 : 900);
        await page.mouse.click(5, h - 5 > 0 && w > 820 ? Math.round(h / 2) : 5);
        await page.waitForTimeout(reduced ? 150 : 700);
        s = await state(page);
        check(s.dialogs === 0, `${slug}: a click on the scrim puts it back`);
        // put back mid-flight: no stuck dialog
        await pickUp(page, id, "click");
        await page.waitForTimeout(120);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(800);
        s = await state(page);
        check(s.dialogs === 0 && s.overflow === "", `${slug}: Esc during the flight still puts it back cleanly`);
      }
    }
    check(errors.length === 0, `${tag} ${label}: no console errors ${errors.join(" | ").slice(0, 400)}`);
    await ctx.close();
  }
}
await browser.close();
check(attempts.length === 0, `requests other than GET / HEAD attempted: ${attempts.length}`);
console.log(results.join("\n"));
const failed = results.some((r) => r.startsWith("FAIL"));
console.log(failed ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED");
console.log(`screenshots: ${OUT}`);
process.exitCode = failed ? 1 : 0;
