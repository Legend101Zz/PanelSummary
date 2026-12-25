// Makes the style of the first-visit film as text: frontend/components/intro/filmStyle.ts, from film.module.css beside it. Run it after each change of the CSS:
//
//   node scripts/intro/make-style.mjs
//
// The film shows its style itself (Film.tsx), so that script and style come together or not at all. As a CSS file of its own, for later, the style came alone:
// Next does not wait for it, and React holds the whole page until it is there. And in the style of a page, everybody would load it who never sees the film.
// What Next does to a `.module.css` is done here: each class and each @keyframes gets a name that nothing else on the site has, and `composes: ... from
// "./cover.module.css"` is written out. One thing is not: Next also adds what older browsers want before a name (-webkit-...). Where the film needs one, its CSS
// says it. It knows what the film's CSS uses, and stops at anything else. filmStyle.test.ts fails when the two do not belong together.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Before the name of every class and every movement. */
export const PREFIX = "introfilm-";
const COVER = "./cover.module.css";

const stop = (why) => {
  throw new Error(`make-style: ${why}`);
};

/** The blocks of a style: [what stands before the brace, what is in it]. */
function blocksOf(css) {
  const blocks = [];
  let [from, open, depth] = [0, 0, 0];
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{" && depth++ === 0) open = i;
    else if (css[i] === "}" && --depth === 0) {
      blocks.push([css.slice(from, open).trim(), css.slice(open + 1, i).trim()]);
      from = i + 1;
    }
    if (depth < 0) stop("a brace too many");
  }
  if (depth || css.slice(from).trim()) stop(`this is no whole rule: ${css.slice(from).trim().slice(0, 60)}`);
  return blocks;
}

/** The declarations of a rule: [name, value]. */
const declarationsOf = (body) => {
  if (/[{}]/.test(body)) stop(`a rule in a rule: ${body.slice(0, 60)}`);
  return body.split(";").flatMap((line) => {
    if (!line.trim()) return [];
    const colon = line.indexOf(":");
    if (colon < 1) stop(`this is no declaration: ${line.trim()}`);
    return [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]];
  });
};

/** No comments, and one space where there were more: also in a text in quotes, so there may be none (known). */
const plain = (css) => css.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").trim();
const tight = (text) => text.replace(/\s*,\s*/g, ",");

/** Stops at what would come out wrong without a word. In quotes stand only the file after `composes` and an attribute's value that is a plain word. */
function known(css) {
  const quotes = css.replace(/(composes: ?[\w-]+ from )"[^"]*"/g, "$1").replace(/(\[[\w-]+=)"[\w-]*"\]/g, "$1]").match(/.{0,40}["'].{0,20}/);
  if (quotes) stop(`something in quotes that it cannot carry over: ${quotes[0]}`);
  if (/url\(/i.test(css)) stop("a file in url(...): its address counts from the CSS file, and here there is none");
  return css;
}

/** The text of filmStyle.ts. `film` and `cover` are the text of film.module.css and of cover.module.css. */
export function filmStyle(film, cover) {
  const css = known(plain(film));
  if (/[`\\]|\$\{/.test(css)) stop("a sign that means something else in the script");
  const moves = [...css.matchAll(/@keyframes ([\w-]+)/g)].map(([, name]) => name);
  const [classes, used] = [new Set(), new Set()];

  const shared = (value) => {
    const [, name, file] = value.match(/^([\w-]+) from "([^"]+)"$/) ?? [];
    const other = plain(cover);
    const rule = file === COVER && blocksOf(other).find(([selector]) => selector === `.${name}`);
    if (!rule) stop(`composes: ${value}. It knows a class of ${COVER}, and no other`);
    if (other.match(new RegExp(`\\.${name}(?![\\w-])`, "g")).length > 1) stop(`.${name} has more than one rule in ${COVER}, and only the first would come along`);
    if (/composes/.test(rule[1])) stop(`.${name} of ${COVER} composes another class`);
    return declarationsOf(known(rule[1]));
  };
  const move = (one) => {
    const name = one.trim().split(" ").find((word) => moves.includes(word));
    if (!name && !/^none\b/.test(one.trim())) stop(`no @keyframes for "animation: ${one.trim()}"`);
    if (name) used.add(name);
    return one.split(" ").map((word) => (word === name ? PREFIX + word : word)).join(" ");
  };
  const body = (text) =>
    declarationsOf(text)
      .flatMap(([name, value]) => (name === "composes" ? shared(value) : [[name, value]]))
      .map(([name, value]) => [name, tight(value)])
      // the commas between two movements, not those in the brackets of a curve
      .map(([name, value]) => `${name}:${/^animation(-name)?$/.test(name) ? value.split(/,(?![^(]*\))/).map(move).join(",") : value}`)
      .join(";");
  const rule = ([selector, text]) => {
    if (/\.(?![a-z])/i.test(selector)) stop(`"${selector}": the name of a class begins with a letter`);
    if (/^@|:global|:local/.test(selector) || !/\.[a-z]/i.test(selector)) stop(`"${selector}" is not a rule for a class of the film`);
    const own = selector.replace(/\.([a-z][\w-]*)/gi, (_, name) => (classes.add(name), `.${PREFIX}${name}`));
    return `${tight(own).replace(/ ([>+~]) /g, "$1")}{${body(text)}}`;
  };
  const lines = blocksOf(css).flatMap(([before, inside]) => {
    if (before.startsWith("@keyframes ")) return `@keyframes ${PREFIX}${before.slice(11)}{${blocksOf(inside).map(([step, text]) => `${tight(step)}{${body(text)}}`).join("")}}`;
    if (before.startsWith("@media ")) return [`${tight(before).replace(/: /g, ":")}{`, ...blocksOf(inside).map(rule), "}"];
    return rule([before, inside]);
  });
  const idle = moves.filter((name) => !used.has(name));
  if (idle.length) stop(`nothing moves by @keyframes ${idle.join(", ")}`);

  return `// Made from film.module.css. Change that one, and run: node scripts/intro/make-style.mjs
export const FILM_STYLE = \`
${lines.join("\n")}
\`;

const styles = {
${[...classes].map((name) => `  ${/^\w+$/.test(name) ? name : `"${name}"`}: "${PREFIX}${name}",`).join("\n")}
};
export default styles;
`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const at = (name) => fileURLToPath(new URL(`../../frontend/components/intro/${name}`, import.meta.url));
  const text = filmStyle(readFileSync(at("film.module.css"), "utf8"), readFileSync(at("cover.module.css"), "utf8"));
  writeFileSync(at("filmStyle.ts"), text);
  console.log(`filmStyle.ts: ${text.length} signs`);
}
