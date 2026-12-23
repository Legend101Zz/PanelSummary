// Settings, "Model and key", with a model key of the person's own. It needs ONLY the web server (no API, no database, no seed, no model):
//
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:3161 npx next dev -p 3160      (any web server of this worktree will do)
//   LOOK_URL=http://localhost:3160 LOOK_API=http://localhost:3161 node scripts/look/model-key-check.mjs [--only wrong,remove,...] [--out <dir>]
//
// Env: LOOK_URL (the web server, default http://localhost:3100), LOOK_API (the origin the page asks for its data, default http://localhost:8000: the
// NEXT_PUBLIC_API_URL the web server was started with), LOOK_OUT (the folder that holds the default screenshot folder). settings-check.mjs runs it too.
//
// At 390x844 and 1440x900, light and dark, a fresh browser for each: every state of the chapter, with its words, a picture, no sideways scroll,
// targets of 44 px, texts of 16 px (sentences) and 14 px (labels), at most one orange control. Then (`password`, `stranger`, `signout`, `delete`, `tabs`, `leave`) what
// happens to a key: whether Chrome wants to save it as a password (its own log says so), when somebody else is signed in meanwhile, when the
// person signs out, deletes the account, removes the key in another tab, or goes away during the test of a key.
//
// THE KEY IS MADE UP, AND NOTHING LEAVES THIS MACHINE. The script answers for MiniMax (api.minimax.io) and for our own API in the browser. A request it
// has no answer for is a FAIL and is aborted, and this Chrome finds no address but localhost, so one that slipped past would reach nobody.
//
// After each state these are searched for the key, whole, in pieces, and written in another way (scripts/own-key-proof/scan.mjs): every request to
// our own two addresses (address, headers, body), cookies, localStorage, sessionStorage, the address of the page, its markup, and the console. 0 places
// may have it. Every request to MiniMax must have it once: in its Authorization header.
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { search } from "../own-key-proof/scan.mjs";
import { errorBlock, launchChrome, lookChecks } from "./kit.mjs";

const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const SECOND = "mmfake-Z1yX3wV5uT7sR9qP2oN4mL6kJ8iH0gF1eD3cB5aA7";
const MINIMAX = "https://api.minimax.io";
const OFFLINE = ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"]; // Chrome finds no other address
const { chromium } = createRequire(new URL("../../package.json", import.meta.url))("playwright-core");
const VIEWS = [
  [390, 844, "light"],
  [390, 844, "dark"],
  [1440, 900, "light"],
  [1440, 900, "dark"],
];
// the words of the screen (WHO_DRAWS and ownKeyWords in frontend/lib/words.ts), written out: a changed promise must be changed here too
const W = {
  free: "6 of 10 left. Drawn with our key. Nothing to set up.",
  own: "Your provider bills you. The key stays in this browser.",
  empty: "Paste the key from your MiniMax account, then test it.",
  untested: "Test the key before you draw with it.",
  testing: "Testing the key… Asking MiniMax for one short answer.",
  works: "Key works: MiniMax answered.",
  wrong: "MiniMax said this key is wrong. Check you copied all of it, then test again.",
  noCredit: "The key is right, but your MiniMax account has no credit left. Add credit at MiniMax, then test again.",
  limit: "MiniMax says this key reached its limit. Try again later.",
  unreachable: "MiniMax did not answer. Check your connection, then test again.",
  noStorage: "This browser can't keep a key. Private windows often can't. Use a normal window.",
  notSent: "PanelSummary did not answer. Your key was not sent. Check your connection, then test again.",
  notSaved: "The key works, but it is not saved. PanelSummary did not answer. Check your connection, then test again.",
  where: "Your key stays in this browser. It is never sent to PanelSummary's server. When your manga draws, this page talks to MiniMax directly. You can check this in the browser's network tab.",
  only: "Saved in this browser only. On a new phone or computer, add it again. Signing out removes it.",
  saved: "A key is saved in this browser.",
  removed: "The key is gone from this browser.",
  stayed: "If you saved a key in this browser, it could not be removed.",
  stayedNext: "To be sure, delete the key at MiniMax.",
  letGo: "You are no longer signed in to the account this page was opened with, so the key you typed was cleared and not saved.",
  left: "You can't use your own key right now. Your key is still in this browser.",
  notRemoved: "The key could not be removed. Try again. To be sure, delete the key at MiniMax.",
};

const free = { limit: 10, used: 4, left: 6, goes_on_left: 3, resets_at: "2026-12-24T00:00:00Z" };
const user = { id: "u-reader", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null };
const MEMBER = { user, signup: "open", google: true, can_make: true, making: "open", free, own_key: true, can_delete: true };
const SECOND_PERSON = { ...MEMBER, user: { ...user, id: "u-writer", name: "Sample Writer", handle: "writer", email: "writer@example.test" } };
const OWNER = { ...MEMBER, user: { ...user, id: "u-owner", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" }, free: null, can_delete: false };
const GUEST = { ...MEMBER, user: null, can_make: false, free: null, own_key: false, can_delete: false };
const LIMITS = { max_pdf_size_mb: 50, max_pdf_pages: 500, max_source_words: 100000, max_edition_pages: 60 };

/** MiniMax, as the script plays it: [status, body], "lost", or a promise of one of them. */
const HELLO = [200, { type: "message", role: "assistant", content: [{ type: "text", text: "Hello" }], usage: { output_tokens: 1 } }];
const refusal = (status, type) => [status, { type: "error", error: { type, message: "no" } }];

export const CASES = [
  "off", "free", "empty", "typed", "shown", "testing", "works", "wrong", "no-credit", "limit", "no-answer", "no-storage", "not-sent", "not-saved", "saved", "another", "removed", "not-removed", "owner", "left", "left-closed", "stayed",
  "password", "stranger", "signout", "delete", "tabs", "leave",
];

/** The keys in this browser's store: "account pair" and the key. Null: there is no store. */
const stored = (page) =>
  page.evaluate(
    () =>
      new Promise((done) => {
        const open = indexedDB.open("ps-own-key");
        open.onerror = () => done(null);
        open.onsuccess = () => {
          const db = open.result;
          const end = (value) => (db.close(), done(value));
          if (!db.objectStoreNames.contains("keys")) return end([]);
          const store = db.transaction("keys").objectStore("keys");
          const names = store.getAllKeys();
          names.onsuccess = () => {
            const all = store.getAll();
            all.onsuccess = () => end(all.result.map((v, i) => [String(names.result[i]), v.key, v.tested_at]));
          };
        };
      }),
  );

/** Runs the cases. `check(passed, message)` gets every result. */
export async function modelKeyChecks({ web, api, out, check, only = CASES }) {
  mkdirSync(out, { recursive: true });
  const [webOrigin, apiOrigin] = [new URL(web).origin, new URL(api).origin];
  const scratch = mkdtempSync(join(tmpdir(), "model-key-"));
  const browser = await launchChrome({ args: OFFLINE });

  /** One browser with one tab on the chapter. `world` is what the two servers say in it; a case changes it while it runs. */
  async function open([w, h, theme], name, more = {}) {
    const world = { me: MEMBER, minimax: HELLO, writes: {}, ...more };
    const tag = `${name} ${w} ${theme}`;
    const said = (passed, what) => check(passed, `${tag}: ${what}`);
    const look = { viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block" };
    // Chrome keeps passwords only in a profile, not in the clean contexts of the other cases, and not while it says that it is automated
    const profile = () => launchChrome({ args: OFFLINE, ignoreDefaultArgs: ["--enable-automation"], ...look }, { launch: (how) => chromium.launchPersistentContext(mkdtempSync(join(scratch, "profile-")), how) });
    const ctx = name === "password" ? await profile() : await browser.newContext(look);
    const ours = []; // every request to our own two addresses, as text
    const asked = []; // the requests to MiniMax
    const lines = []; // the console
    const errors = [];
    const strays = [];
    const answer = (route, [status, body]) =>
      route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": webOrigin, "access-control-allow-credentials": "true" }, body: JSON.stringify(body) }).catch(() => undefined);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.protocol === "chrome:") return route.continue(); // Chrome's own page, in `password`
      const all = { method: req.method(), url: req.url(), headers: await req.allHeaders().catch(() => req.headers()), body: req.postDataBuffer()?.toString("latin1") ?? null };
      if (url.origin === MINIMAX) {
        asked.push(all);
        const says = await world.minimax;
        return says === "lost" ? route.abort().catch(() => undefined) : answer(route, says);
      }
      if (url.origin === webOrigin || url.origin === apiOrigin) ours.push(JSON.stringify(all));
      if (url.origin === webOrigin && req.method() === "GET") return route.continue().catch(() => undefined);
      if (url.origin === apiOrigin) {
        const what = `${req.method()} ${url.pathname}`;
        if (what === "GET /auth/me") return world.me === "lost" ? route.abort().catch(() => undefined) : answer(route, [200, world.me]);
        if (what === "GET /status") return answer(route, [200, { api: "ok", limits: LIMITS, plan_review_default: false }]);
        if (what === "GET /reports") return answer(route, world.me.user?.role === "owner" ? [200, []] : [404, { detail: "Not here." }]); // the owner's Settings have a chapter for them
        if (what === "GET /books") return answer(route, [200, []]);
        if (what === "GET /samples" || what.startsWith("GET /samples/")) return answer(route, [404, { detail: "Not found" }]); // the shelf, in `leave`
        if (world.writes[what]) return answer(route, await world.writes[what]());
      }
      strays.push(`${req.method()} ${url.origin}${url.pathname}`);
      return route.abort().catch(() => undefined);
    });
    // the site has no WebSocket; a development server has one of its own, for its reloads
    await ctx.routeWebSocket(/./, (ws) => {
      ours.push(ws.url());
      if (new URL(ws.url()).host !== new URL(webOrigin).host) return void strays.push(`a WebSocket to ${ws.url()}`);
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        ours.push(message.toString("latin1"));
        server.send(message);
      });
    });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("ps-theme", t);
      } catch {}
    }, theme);
    const tab = async () => {
      const page = await ctx.newPage();
      page.on("console", (m) => {
        lines.push(m.text());
        if (m.type() === "error" && !/Failed to load resource|net::/.test(m.text())) errors.push(m.text());
      });
      page.on("pageerror", (e) => {
        lines.push(String(e));
        errors.push(String(e));
      });
      await load(page);
      return on(page);
    };
    /** Opens the chapter, or loads it again as a reload does. */
    const load = async (page) => {
      await page.goto(`${web}/settings`, { waitUntil: "load", timeout: 60000 });
      await page.waitForSelector("#account", { timeout: 20000 });
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
      // the key store has answered, where the panel asks it
      await page.waitForFunction(() => !document.querySelector("[data-own-key][aria-hidden]"), null, { timeout: 10000 });
      await page.waitForTimeout(150);
    };
    /** What a case does on one page. */
    const on = (page) => {
      const chapter = page.locator("#model");
      const press = (button) => chapter.getByRole("button", { name: button, exact: true }).click({ timeout: 5000 });
      const field = page.locator("[data-own-key] input");
      return {
        page,
        chapter,
        field,
        press,
        reload: () => load(page),
        own: () => chapter.getByRole("radio", { name: "My own key" }).check(),
        type: async (key) => {
          await field.click();
          await page.keyboard.insertText(key); // as a paste does
        },
        text: async () => (await chapter.innerText({ timeout: 5000 }).catch(() => "")).replace(/\s+/g, " ").trim(),
        /** Waits for these words, then checks how they are announced. */
        says: async (words, role) => {
          const at = role ? chapter.locator(`[role=${role}]`).filter({ hasText: words }) : chapter.getByText(words);
          const there = await at.first().waitFor({ timeout: 8000 }).then(() => true, () => false);
          said(there, `it says ${role ? `(${role}) ` : ""}"${words}"${there ? "" : `; the chapter says ${JSON.stringify(await chapter.innerText().catch(() => "nothing"))}`}`);
        },
        focusOn: async (words) => {
          const text = await page.evaluate(() => (document.activeElement === document.body ? "nothing" : document.activeElement?.textContent ?? ""));
          said(text.replace(/\s+/g, " ").includes(words), `the focus is on "${words}" (it is on "${text.slice(0, 60)}")`);
        },
      };
    };
    for (const page of ctx.pages()) await page.close(); // a profile opens with an empty tab
    const first = await tab();
    return {
      ...first, ctx, world, asked, tab, said, theme, w,
      stored: () => stored(first.page),
      /** The look of the chapter, its picture, and the search for the key. */
      async finish({ picture = true, scope = "#model", requests = 0, keys = [KEY] } = {}) {
        const { page, chapter } = first;
        if (picture) {
          if (scope === "#model") await page.evaluate(() => {
            // the bars that stay on the screen would lie over the picture of a chapter that is higher than the screen
            for (const e of document.querySelectorAll("body *")) if (/fixed|sticky/.test(getComputedStyle(e).position)) e.style.visibility = "hidden";
          });
          for (const [passed, message] of await lookChecks(page, scope, tag)) check(passed, message);
          const orange = await chapter.locator("button, a").evaluateAll((els) => els.filter((e) => getComputedStyle(e).backgroundColor === "rgb(242, 107, 29)").length);
          said(orange <= 1, `${orange} orange controls, at most one`);
          await page.screenshot({ path: join(out, `${name}-${w}-${theme}.png`), ...(scope === "#model" ? { fullPage: true, clip: await clipOf(page, w) } : {}) });
        }
        said(asked.length === requests, `${requests} requests to MiniMax (${asked.length})`);
        for (const { method, url, headers, body } of asked) {
          const own = keys.find((key) => headers.authorization === `Bearer ${key}`);
          const rest = JSON.stringify({ url, body, headers: { ...headers, authorization: "" } });
          said(method === "POST" && !!own && !rest.includes(own.slice(-8)), "the request to MiniMax has the key in its Authorization header and nowhere else");
          said(!headers.cookie, "the request to MiniMax has no cookie");
        }
        const places = {
          "requests to our own addresses": ours,
          "the console": lines,
          cookies: [JSON.stringify(await ctx.cookies())],
          "the page": await Promise.all(ctx.pages().map((p) => p.evaluate(() => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, history.state, window.name, document.documentElement.outerHTML])))),
        };
        for (const [place, texts] of Object.entries(places)) {
          const file = join(scratch, "place.txt");
          writeFileSync(file, texts.join("\n") + "\n");
          const hits = keys.flatMap((key) => search([file], key));
          said(hits.length === 0, `${place} (${texts.length}): the key is in ${hits.length} places${hits[0] ? ` (${hits[0].form})` : ""}`);
        }
        said(ours.length > 0, `${ours.length} requests to our own addresses were looked at`);
        said(strays.length === 0, `no request without an answer of this script${strays.length ? `: ${strays.join(", ")}` : ""}`);
        said(errors.length === 0, `no console errors${errorBlock(errors)}`);
        await ctx.close();
      },
    };
  }

  const clipOf = (page, width) =>
    page.locator("#model").evaluate((e, width) => {
      const r = e.getBoundingClientRect();
      return { x: Math.max(0, r.left - 24), y: Math.max(0, r.top + scrollY - 16), width: Math.min(width - Math.max(0, r.left - 24), r.width + 48), height: r.height + 40 };
    }, width);
  /** A key that is saved and was seen to work, then a reload. */
  const withSaved = async (s, key = KEY) => {
    await s.own();
    await s.type(key);
    await s.press("Test key");
    await s.says(W.works, "status");
  };
  const noStore = () => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("no", "SecurityError");
    };
  };

  /** Each case leaves the state on the screen, and says how to finish. */
  const refused = (minimax, words) => async (s) => {
    s.world.minimax = minimax;
    await s.own();
    await s.type(KEY);
    await s.press("Test key");
    await s.says(words, "alert");
    s.said((await s.field.inputValue()) === KEY, "the key stays in the field to be mended");
    s.said((await s.stored())?.length === 0, "nothing is saved");
    return { requests: 1 };
  };
  const run = {
    off: async (s) => {
      const text = await s.text();
      s.said(/Free pages: 6 of 10 left/.test(text) && !/own key|MiniMax/i.test(text) && (await s.chapter.locator("input, button, select").count()) === 0, `without own_key: the free pages and nothing about a key (${JSON.stringify(text)})`);
    },
    free: async (s) => {
      await s.says(W.free);
      await s.says(W.own);
      s.said(await s.chapter.getByRole("radio", { name: "Free pages" }).isChecked(), "Free pages is chosen");
      s.said((await s.chapter.locator("[data-own-key]").count()) === 0, "the part of the key is not there");
      // the arrow keys move between the cards, and the choice is kept
      await s.chapter.getByRole("radio", { name: "Free pages" }).focus();
      await s.page.keyboard.press("ArrowRight");
      s.said(await s.chapter.getByRole("radio", { name: "My own key" }).isChecked(), "the right arrow chooses My own key");
      await s.says(W.empty);
      await s.reload();
      s.said(await s.chapter.getByRole("radio", { name: "My own key" }).isChecked(), "a reload keeps the choice");
      await s.chapter.getByRole("radio", { name: "Free pages" }).check();
    },
    empty: async (s) => {
      await s.own();
      for (const words of [W.empty, W.where, W.only]) await s.says(words);
      s.said((await s.chapter.getByRole("combobox", { name: "Model" }).locator("option").allInnerTexts()).join() === "MiniMax M3.1 Flash", "the model is MiniMax M3.1 Flash");
      const field = s.page.getByLabel("MiniMax key", { exact: true });
      const has = await field.evaluate((e) => [e.type, e.getAttribute("autocomplete"), e.getAttribute("name"), e.form !== null, e.placeholder]);
      s.said(JSON.stringify(has) === JSON.stringify(["password", "one-time-code", null, false, "Paste your key"]), `the field: ${JSON.stringify(has)}`);
      s.said((await s.chapter.getByRole("button", { name: "Test key" }).getAttribute("aria-disabled")) === "true", "Test key is off");
    },
    typed: async (s) => {
      await s.own();
      await s.type(KEY);
      await s.says(W.untested);
      s.said((await s.field.getAttribute("type")) === "password", "the key is hidden");
    },
    shown: async (s) => {
      await s.own();
      await s.type(KEY);
      await s.press("Show");
      s.said((await s.field.getAttribute("type")) === "text" && (await s.field.inputValue()) === KEY, "Show shows it");
      await s.press("Hide");
      s.said((await s.field.getAttribute("type")) === "password", "Hide hides it");
      await s.press("Show");
    },
    testing: async (s) => {
      s.world.minimax = new Promise(() => {});
      await s.own();
      await s.type(KEY);
      await s.press("Test key");
      await s.says(W.testing, "status");
      return { requests: 1 };
    },
    works: async (s) => {
      await s.own();
      await s.type(` ${KEY} `);
      const field = await s.field.elementHandle();
      await s.press("Test key");
      await s.says(W.works, "status");
      await s.says(W.saved);
      await s.focusOn(W.works);
      const left = await field.evaluate((e) => [e.isConnected, e.value, e._valueTracker?.getValue() ?? "", e.getAttribute("value") ?? ""]);
      s.said(JSON.stringify(left) === JSON.stringify([false, "", "", ""]), `the field is off the page and empty, also where React watches it (${JSON.stringify(left.map((x) => (typeof x === "string" ? x.length : x)))} characters)`);
      const keys = await s.stored();
      s.said(keys?.length === 1 && keys[0][0].includes(user.id) && keys[0][1] === KEY && !!keys[0][2], "the browser's store has the key once, for this account, noted as tested");
      return { requests: 1 };
    },
    wrong: refused(refusal(401, "authentication_error"), W.wrong),
    "no-credit": refused(refusal(402, "billing_error"), W.noCredit),
    limit: refused(refusal(429, "rate_limit_error"), W.limit),
    "no-answer": refused("lost", W.unreachable),
    "no-storage": async (s) => {
      await s.ctx.addInitScript(noStore);
      await s.reload();
      await s.own();
      await s.says(W.noStorage, "alert");
      await s.type(KEY);
      await s.press("Test key");
      await s.says(W.noStorage, "alert");
    },
    "not-sent": async (s) => {
      await s.own();
      await s.type(KEY);
      s.world.me = "lost";
      await s.press("Test key");
      await s.says(W.notSent, "alert");
      s.said((await s.field.inputValue()) === KEY, "the key stays in the field to try again");
    },
    "not-saved": async (s) => {
      s.world.minimax = new Promise((r) => (s.world.answer = r));
      await s.own();
      await s.type(KEY);
      await s.press("Test key");
      await s.says(W.testing, "status");
      s.world.me = "lost";
      s.world.answer(HELLO);
      await s.says(W.notSaved, "alert");
      s.said((await s.stored())?.length === 0, "nothing is saved");
      return { requests: 1 };
    },
    saved: async (s) => {
      await withSaved(s);
      await s.reload();
      await s.says(W.saved);
      s.said((await s.field.count()) === 0, "after a reload there is no field, so the key is not in it");
      return { requests: 1 };
    },
    another: async (s) => {
      await withSaved(s);
      await s.reload();
      await s.press("Use another key");
      s.said((await s.field.inputValue()) === "", "the field is empty");
      await s.type(SECOND);
      s.world.minimax = refusal(401, "authentication_error");
      await s.press("Test key");
      await s.says(W.wrong, "alert");
      s.said((await s.stored())?.[0]?.[1] === KEY, "the saved key stays while the new one does not work");
      s.world.minimax = HELLO;
      await s.press("Test key");
      await s.says(W.works, "status");
      const keys = await s.stored();
      s.said(keys?.length === 1 && keys[0][1] === SECOND, "then the new one is in its place");
      await s.press("Use another key");
      return { requests: 3, keys: [KEY, SECOND] };
    },
    removed: async (s) => {
      await withSaved(s);
      await s.reload();
      await s.press("Remove key from this browser");
      await s.says(W.removed);
      await s.focusOn(W.removed);
      await s.says(W.empty);
      s.said((await s.stored())?.length === 0, "the store has no key");
      return { requests: 1 };
    },
    "not-removed": async (s) => {
      await withSaved(s);
      await s.page.evaluate(noStore);
      await s.press("Remove key from this browser");
      await s.says(W.notRemoved, "alert");
      return { requests: 1 };
    },
    owner: async (s) => {
      const text = await s.text();
      s.said(/PanelSummary's key Nothing to set up\. My own key/.test(text) && !/free pages/i.test(text), `the site owner: PanelSummary's key and their own, no free pages (${JSON.stringify(text)})`);
      await s.own();
    },

    left: async (s) => {
      // a key is saved, then the site switches own keys off
      await withSaved(s);
      s.world.me = { ...MEMBER, own_key: false };
      await s.reload();
      await s.says(W.left);
      const text = await s.text();
      s.said(/Free pages: 6 of 10 left/.test(text) && !text.includes("My own key") && (await s.chapter.locator("input, select").count()) === 0, `the free pages, that sentence and the button, and no field (${JSON.stringify(text)})`);
      return { requests: 1 };
    },
    "left-closed": async (s) => {
      // making is closed: without the key there is no chapter at all
      s.world.me = { ...MEMBER, own_key: false, can_make: false, making: "owner" };
      await s.reload();
      s.said((await s.chapter.count()) === 0, "with no key there is no chapter");
      s.world.me = MEMBER;
      await s.reload();
      await withSaved(s);
      s.world.me = { ...MEMBER, own_key: false, can_make: false, making: "owner" };
      await s.reload();
      await s.says(W.left);
      s.said((await s.stored())?.length === 1, "the key is still there");
      await s.press("Remove key from this browser");
      await s.says(W.removed);
      await s.focusOn(W.removed);
      s.said((await s.stored())?.length === 0, "and then it is gone");
      return { requests: 1 };
    },

    stayed: async (s) => {
      // the browser does not remove the key: the person is signed out all the same, and the next page says it, once
      const leaves = async (go) => {
        await withSaved(s);
        await s.page.evaluate(() => {
          IDBObjectStore.prototype.clear = () => {
            throw new DOMException("no", "UnknownError");
          };
        });
        await go();
        const notice = s.page.locator("[data-key-stayed] [role=alert]");
        await notice.waitFor({ timeout: 15000 }).catch(() => undefined);
        await s.page.waitForTimeout(1500); // after a reload Chrome goes back to where the person was, and that comes after the notice
        const text = ((await notice.count()) ? await notice.innerText() : "").replace(/\s+/g, " ");
        s.said(text === `${W.stayed} ${W.stayedNext}`, `the next page says it (${JSON.stringify(text)})`);
        const at = await notice.boundingBox();
        s.said(!!at && at.y >= 0 && at.y + at.height <= s.page.viewportSize().height, `and it is on the screen (from ${Math.round(at?.y ?? -1)} px)`);
        s.said(await notice.evaluate((e) => document.activeElement === e), "and it has the focus");
        s.said((await s.page.evaluate(() => JSON.stringify({ ...sessionStorage }))).includes("ps-key-stayed") === false, "the mark is taken away");
      };
      s.world.writes["POST /auth/delete"] = s.world.writes["POST /auth/signout"] = async () => ((s.world.me = GUEST), [200, { ok: true }]);
      await leaves(async () => {
        await s.page.locator("#account").getByRole("button", { name: "Delete account…" }).click();
        const dialog = s.page.getByRole("dialog", { name: "Delete your account?" });
        await dialog.getByRole("textbox").fill("sample");
        await dialog.getByRole("button", { name: "Delete my account" }).click();
        await s.page.waitForURL((u) => u.pathname === "/shelf", { timeout: 15000 });
      });
      s.said((await s.page.locator("body").innerText()).includes("Your account was deleted."), "beside the word that the account was deleted");
      s.world.me = MEMBER;
      await s.reload();
      s.said((await s.page.locator("[data-key-stayed]").count()) === 0, "a reload does not say it again");
      await s.own(); // the choice was set back to the free pages
      await s.press("Remove key from this browser");
      await s.says(W.removed);
      await leaves(async () => {
        // the address names a chapter further down, and the page is there
        await s.page.locator('a[href="#account"]').first().click();
        await s.page.locator("#account").getByRole("button", { name: "Sign out" }).click();
      });
      await s.page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
      return { requests: 2, scope: "[data-key-stayed]" };
    },

    // ---- where a saved key goes
    password: async (s) => {
      /** What Chrome's password manager writes down while `act` runs with a typed key. */
      const log = async (act) => {
        const page = await s.ctx.newPage();
        await page.goto("chrome://password-manager-internals");
        s.world.minimax = HELLO;
        await s.reload();
        await s.own();
        await s.field.waitFor();
        await act();
        await s.page.waitForTimeout(1500);
        const text = await page.evaluate(() => document.body.innerText);
        await page.close();
        if ((await s.stored())?.length) await s.press("Remove key from this browser").then(() => s.says(W.removed));
        return { saw: text.includes("ProvisionallySaveForm"), asks: /Decision: ASK|Show password prompt/.test(text) };
      };
      const works = async () => {
        await s.type(KEY);
        await s.press("Test key");
        await s.says(W.works, "status");
      };
      const old = await log(async () => {
        await s.field.evaluate((e) => e.setAttribute("autocomplete", "off"));
        await works();
      });
      s.said(old.saw && old.asks, "control: with autocomplete=off this Chrome wants to save the key as a password, and its log says so");
      const now = await log(works);
      s.said(now.saw && !now.asks, "Chrome does not offer to save a key that works");
      const shown = await log(async () => {
        await s.press("Show");
        await works();
      });
      s.said(shown.saw && !shown.asks, "nor one that was shown");
      const refused = await log(async () => {
        s.world.minimax = refusal(401, "authentication_error");
        await s.type(KEY);
        await s.press("Test key");
        await s.says(W.wrong, "alert");
        await s.chapter.getByRole("radio", { name: "Free pages" }).check(); // the field goes off the page
      });
      s.said(refused.saw && !refused.asks, "nor one that was refused, when the field goes");
      return { requests: 4, picture: false };
    },
    stranger: async (s) => {
      // somebody else signs in, in another tab, while a key is typed here; then again while MiniMax is asked; and the person is only signed out
      const isTheirs = async (when) => {
        await s.page.locator("#account").getByText("writer@example.test").waitFor({ timeout: 8000 }).catch(() => undefined);
        s.said((await s.page.locator("#account").innerText()).includes("writer@example.test"), `${when}: the page turns into theirs`);
        s.said((await s.stored())?.length === 0, `${when}: nothing is saved`);
        await s.says(W.letGo, "alert");
        await s.focusOn(W.letGo);
      };
      await s.own();
      await s.type(KEY);
      let field = await s.field.elementHandle();
      s.world.me = SECOND_PERSON;
      await s.press("Test key");
      await isTheirs("before the test");
      s.said(s.asked.length === 0, "the key did not go out");
      s.said((await field.evaluate((e) => e.value + e._valueTracker?.getValue())) === "", "the field is empty");
      s.world.me = MEMBER;
      s.world.minimax = new Promise((r) => (s.world.answer = r));
      await s.reload();
      await s.own();
      await s.type(KEY);
      field = await s.field.elementHandle();
      await s.press("Test key");
      await s.says(W.testing, "status");
      s.world.me = SECOND_PERSON;
      s.world.answer(HELLO);
      await isTheirs("during the test");
      s.said((await field.evaluate((e) => e.value + e._valueTracker?.getValue())) === "", "the field is empty");
      s.world.me = MEMBER;
      await s.reload();
      s.said((await s.chapter.getByText(W.letGo).count()) === 0, "a reload takes the sentence away");
      await s.own();
      await s.type(KEY);
      s.world.me = GUEST;
      await s.press("Test key");
      await s.says(W.letGo, "alert");
      s.said((await s.text()) === `03 Model and key ${W.letGo}`, `with nobody here the chapter says that and nothing else (${JSON.stringify(await s.text())})`);
      return { requests: 1 };
    },
    signout: async (s) => {
      await withSaved(s);
      let then = null;
      s.world.writes["POST /auth/signout"] = async () => {
        then = await s.stored();
        s.world.me = GUEST;
        return [200, { ok: true }];
      };
      await s.page.locator("#account").getByRole("button", { name: "Sign out" }).click();
      await s.page.waitForFunction(() => !document.querySelector("#model"), null, { timeout: 15000 }).catch(() => undefined);
      s.said(then?.length === 0, `the key was gone before our server was asked to sign out (${then?.length ?? "not asked"})`);
      s.said((await s.chapter.count()) === 0, "a guest has no Model and key");
      s.said((await s.page.evaluate(() => localStorage.getItem("ps-draw-with"))) !== "own", "the next person here starts with the free pages");
      return { requests: 1, picture: false };
    },
    delete: async (s) => {
      await withSaved(s);
      let then = null;
      s.world.writes["POST /auth/delete"] = async () => {
        then = await s.stored();
        s.world.me = GUEST;
        return [200, { ok: true }];
      };
      await s.page.locator("#account").getByRole("button", { name: "Delete account…" }).click();
      const dialog = s.page.getByRole("dialog", { name: "Delete your account?" });
      await dialog.getByRole("textbox").fill("sample");
      await dialog.getByRole("button", { name: "Delete my account" }).click();
      for (let i = 0; i < 60 && !then; i++) await s.page.waitForTimeout(100);
      s.said(then?.length === 0, `the key was gone before our server was asked to delete the account (${then?.length ?? "not asked"})`);
      await s.page.getByText("Your account was deleted.").waitFor({ timeout: 20000 }); // the page loads again on the shelf: what follows reads the new one
      return { requests: 1, picture: false };
    },
    tabs: async (s) => {
      await withSaved(s);
      const b = await s.tab();
      await b.says(W.saved);
      await b.press("Use another key");
      await b.type(SECOND);
      s.world.minimax = new Promise((r) => (s.world.answer = r));
      await b.press("Test key");
      await b.says(W.testing, "status");
      await s.press("Remove key from this browser");
      await s.says(W.removed);
      await b.says(W.empty);
      s.said((await b.field.inputValue()) === "", "the other tab's field is emptied");
      s.world.answer(HELLO);
      await b.page.waitForTimeout(700);
      s.said((await s.stored())?.length === 0, "a test that was running in the other tab saves nothing");
      s.said(!(await b.text()).includes(W.works), "and it does not say that the key works");
      return { requests: 2, picture: false, keys: [KEY, SECOND] };
    },
    leave: async (s) => {
      s.world.minimax = new Promise((r) => (s.world.answer = r));
      await s.own();
      await s.type(KEY);
      await s.press("Test key");
      await s.says(W.testing, "status");
      const field = await s.field.elementHandle();
      await s.page.locator('a[href="/shelf"]:visible').first().click();
      await s.page.waitForURL((u) => u.pathname === "/shelf", { timeout: 20000 });
      await s.page.waitForFunction(() => !document.querySelector("#model"), null, { timeout: 10000 });
      s.world.answer(HELLO);
      await s.page.waitForTimeout(700);
      s.said((await s.stored())?.length === 0, "the person left during the test: nothing is saved");
      s.said((await field.evaluate((e) => e.value + e._valueTracker?.getValue())) === "", "and the field that went with the page is empty");
      return { requests: 1, picture: false };
    },
  };

  try {
    for (const name of CASES.filter((c) => only.includes(c))) {
      // the cases without a picture: once
      for (const view of ["password", "stranger", "signout", "delete", "tabs", "leave"].includes(name) ? [VIEWS[2]] : VIEWS) {
        let s;
        try {
          s = await open(view, name, name === "off" ? { me: { ...MEMBER, own_key: false } } : name === "owner" ? { me: OWNER } : {});
          await s.finish((await run[name](s)) ?? {});
        } catch (e) {
          check(false, `${name} ${view[0]} ${view[2]}: it stopped: ${String(e).split("\n")[0].slice(0, 300)}`);
        } finally {
          await s?.ctx.close(); // a profile's Chrome is a browser of its own: left open, this script would never end
        }
      }
    }
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const only = option("--only")?.split(",") ?? CASES;
  const unknown = only.filter((c) => !CASES.includes(c));
  if (unknown.length) {
    console.log(`FAILED: 0 ok, 1 failed. --only knows ${CASES.join(", ")}, not "${unknown.join(", ")}".`);
    process.exit(2);
  }
  const results = [];
  await modelKeyChecks({
    web: (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, ""),
    api: (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, ""),
    out: resolve(option("--out") ?? join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "model-key")),
    only,
    check: (passed, message) => {
      results.push(passed);
      console.log(`${passed ? "ok   " : "FAIL "}${message}`);
    },
  });
  const failed = results.filter((passed) => !passed).length;
  console.log(`${failed || !results.length ? "FAILED" : "PASSED"}: ${results.length - failed} ok, ${failed} failed`);
  process.exitCode = failed || !results.length ? 1 : 0;
}
