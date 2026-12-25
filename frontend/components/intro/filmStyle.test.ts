// The film's style is written in film.module.css and travels as text in the film's script (filmStyle.ts, made by scripts/intro/make-style.mjs).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { filmStyle, PREFIX } from "../../../scripts/intro/make-style.mjs";
import styles, { FILM_STYLE } from "./filmStyle";

const root = resolve(__dirname, "../..");
const read = (name: string) => readFileSync(resolve(__dirname, name), "utf8");
const paper = ".paper { color: red; z-index: 100; /* high */ }\n.cover { composes: paper; }";
/** The text and the names that a small style becomes. */
const made = (css: string, cover = paper): { text: string; names: Record<string, string> } => {
  const file = filmStyle(css, cover);
  return { text: file.match(/`([\s\S]*?)`/)![1].trim(), names: Object.fromEntries([...file.matchAll(/^ {2}"?([\w-]+)"?: "([^"]+)",$/gm)].map(([, name, value]) => [name, value])) };
};

describe("the film's style as text", () => {
  it("belongs to film.module.css and to the paper of cover.module.css", () => {
    const same = read("filmStyle.ts") === filmStyle(read("film.module.css"), read("cover.module.css"));
    expect(same, "components/intro/filmStyle.ts is older than the CSS. Run: node scripts/intro/make-style.mjs").toBe(true);
  });

  it("every class and every movement has a name that nothing else on the site has", () => {
    const site: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = resolve(dir, name);
        if (/^(node_modules|\.next.*|public)$/.test(name)) continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?|css)$/.test(name) && !/^filmStyle\.|\.test\./.test(name) && readFileSync(path, "utf8").includes(PREFIX)) site.push(relative(root, path));
      }
    };
    walk(root);
    expect(site).toEqual([]);
    expect(Object.keys(styles).length).toBeGreaterThan(30);
    for (const [name, full] of Object.entries(styles)) expect(full).toBe(PREFIX + name);
    const selectors = FILM_STYLE.replace(/\{[^{}]*\}/g, "{}");
    for (const [, name] of selectors.matchAll(/\.([a-zA-Z][\w-]*)/g)) expect(name.startsWith(PREFIX), name).toBe(true);
    const moves = [...FILM_STYLE.matchAll(/@keyframes ([\w-]+)/g)].map(([, name]) => name);
    expect(moves.length).toBeGreaterThan(15);
    for (const name of moves) {
      expect(name.startsWith(PREFIX), name).toBe(true);
      expect(FILM_STYLE.split(name).length, `${name} is used`).toBeGreaterThan(2);
    }
  });

  it("the paper that the film shares with its cover is written into it", () => {
    const film = FILM_STYLE.match(/^\.introfilm-film\{([^}]*)\}/m)![1];
    for (const said of ["position:fixed", "inset:0", "z-index:100", "--app-paper:#F4EFE3", "background:var(--app-paper)", "color-scheme:light"]) expect(film.split(";")).toContain(said);
    expect(FILM_STYLE).not.toContain("composes");
  });

  it("leaves out comments and needless spaces, and nothing that means something", () => {
    const { text, names } = made(`/* a .note { */
.film { composes: paper from "./cover.module.css"; /* here */
  width: calc((var(--x) - 2 * 3px) * 1.5);  --a: 1px;
}
.a > .b-c + li:nth-child(2) , .a [data-x="1"]  .a:is(.film, b) { margin: 0 auto; }
@media (min-width: 10px) and (max-height: 20.5px), (min-aspect-ratio: 1/1) { .a { color: blue } }`);
    expect(text.split("\n")).toEqual([
      ".introfilm-film{color:red;z-index:100;width:calc((var(--x) - 2 * 3px) * 1.5);--a:1px}",
      '.introfilm-a>.introfilm-b-c+li:nth-child(2),.introfilm-a [data-x="1"] .introfilm-a:is(.introfilm-film,b){margin:0 auto}',
      "@media (min-width:10px) and (max-height:20.5px),(min-aspect-ratio:1/1){",
      ".introfilm-a{color:blue}",
      "}",
    ]);
    expect(names).toEqual({ film: "introfilm-film", a: "introfilm-a", "b-c": "introfilm-b-c" });
  });

  it("a movement keeps its times and its curve: only its own name is another one", () => {
    const { text } = made(`.a { animation: fall 780ms 250ms backwards, again .6s cubic-bezier(.45, 0, .9, .65); --fall: 1; transition: fall 1s; }
.b { animation: none !important; }
@keyframes fall { from, 12.5% { transform: scale(0); } }
@keyframes again { 40% { opacity: 0.5; } }`);
    expect(text.split("\n")).toEqual([
      ".introfilm-a{animation:introfilm-fall 780ms 250ms backwards,introfilm-again .6s cubic-bezier(.45,0,.9,.65);--fall:1;transition:fall 1s}",
      ".introfilm-b{animation:none !important}",
      "@keyframes introfilm-fall{from,12.5%{transform:scale(0)}}",
      "@keyframes introfilm-again{40%{opacity:0.5}}",
    ]);
  });

  it("stops at what it does not know, instead of writing half a style", () => {
    for (const css of [
      ".a { composes: b; }",
      '.a { composes: paper from "./other.module.css"; }',
      '.a { composes: none from "./cover.module.css"; }',
      ":global(.a) { color: red; }",
      '@import "x.css";',
      "@supports (display: grid) { .a { color: red; } }",
      ".a { animation: gone 1s; }",
      "@keyframes left { from { opacity: 0; } }",
      ".a { .b { color: red; } }",
      ".a { background: url(`x`); }",
      '.a { content: "\\201C"; }',
      ".a { color: red;",
      "p { color: red; }",
    ])
      expect(() => filmStyle(css, paper), css).toThrow(/make-style/);
  });

  describe("and says which thing it is that it would write wrongly", () => {
    const stops = (cases: string[], why: RegExp) => {
      for (const css of cases) expect(() => filmStyle(css, paper), css).toThrow(why);
    };
    it("a text in quotes: it would lose spaces and what looks like a comment", () => {
      stops(['.a::before { content: "one, two  three"; }', '.a::before { content: "/* x */"; }', ".a::before { content: ''; }", '.a { font-family: "Some Font"; }', '.a::before { content: "[x="; }'], /in quotes/);
    });
    it("the value of an attribute that is no plain word: a dot in it would be taken for a class", () => {
      stops(['.a[data-x="v1.beta"] { color: red; }', '.a[data-x="a  b"] { color: red; }', ".a[data-x='1'] { color: red; }"], /in quotes/);
      expect(made('.a[data-x="v1-beta"] { color: red; }').text).toBe('.introfilm-a[data-x="v1-beta"]{color:red}');
    });
    it("a class that begins with no letter: it would keep its name", () => {
      stops(["._b { color: red; }", ".-b { color: red; }", ".a ._b { color: red; }", "@media (min-width: 1px) { .a.-b { color: red; } }"], /begins with a letter/);
    });
    it("a file: its address counts from the CSS, and a style in the page has none", () => {
      stops([".a { background: url(./art/x.webp); }", ".a { background: URL( x.webp ); }"], /url\(/);
      stops(['.a { background: url("./art/x.webp"); }'], /make-style/);
    });
    it("a class of the cover that has more than its one rule: the others would be lost", () => {
      const film = '.a { composes: paper from "./cover.module.css"; }';
      expect(made(film).text).toBe(".introfilm-a{color:red;z-index:100}");
      expect(made(film, `${paper} .paper-2 { color: blue; }`).text).toBe(".introfilm-a{color:red;z-index:100}");
      for (const more of [".paper:focus { outline: none; }", ".paper { color: blue; }", "@media (min-width: 1px) { .paper { color: blue; } }", ".cover .paper { color: blue; }"])
        expect(() => filmStyle(film, `${paper} ${more}`), more).toThrow(/more than one rule/);
      for (const inside of ['content: "x"', "background: url(x.webp)", "composes: other"]) expect(() => filmStyle(film, `.paper { ${inside}; }`), inside).toThrow(/make-style/);
    });
  });
});

describe("what the film's script brings with it", () => {
  /** Every file that `entry` has from its start: what it imports by name, and so on. An `import(...)` is a file of its own, for later. */
  const has = (entry: string, all = new Set<string>()): Set<string> => {
    if (all.has(entry)) return all;
    all.add(entry);
    if (!/\.tsx?$/.test(entry)) return all;
    for (const [, only, path] of readFileSync(entry, "utf8").matchAll(/^(?:import|export)\s+(type\s)?(?:[^"';]*?\sfrom\s+)?"([^"]+)";/gm)) {
      if (only || !/^(@\/|\.)/.test(path)) continue;
      const plain = path.startsWith("@/") ? resolve(root, path.slice(2)) : resolve(entry, "..", path);
      const file = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => plain + end).find((f) => existsSync(f) && statSync(f).isFile());
      if (file) has(file, all);
    }
    return all;
  };
  const cssOf = (files: Set<string>) => [...files].filter((f) => f.endsWith(".css")).map((f) => relative(root, f));

  it("no CSS file that the page under it does not have from its start: a file of its own can be late or lost alone, and the film does not know it", () => {
    const film = cssOf(has(resolve(__dirname, "Film.tsx")));
    expect(film.length).toBeGreaterThan(5); // the kit of the site: it was read
    for (const page of ["feed", "settings"]) {
      const files = has(resolve(root, `app/(app)/${page}/page.tsx`), has(resolve(root, "app/(app)/layout.tsx"), has(resolve(root, "app/layout.tsx"))));
      expect([...files].map((f) => relative(root, f)), page).not.toContain("components/intro/Film.tsx");
      const css = cssOf(files);
      expect(film.filter((f) => !css.includes(f)), page).toEqual([]);
      expect(css, page).not.toContain("components/intro/film.module.css");
    }
  });
});
