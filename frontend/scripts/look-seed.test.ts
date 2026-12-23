// The look scripts' seed call (scripts/look/kit.mjs `seedFixture`): a limit for each try, one more try with a printed line, a plain failure
// after the second, and no seed at all when the script is aimed at another stack without its database. The seed program is replaced by a
// small shell script in a temporary folder, so no database is touched.
import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs module, not typed
import { HAPPY, PRIVATE_TITLE, STOPPED_TITLE, cleanSeedEnv, endSeeds, errorBlock, errorText, seedFixture, stackProblem } from "../../scripts/look/kit.mjs";

/**
 * Is this process running? A killed process whose parent has not collected it yet is a zombie: it is dead, but `process.kill(pid, 0)` still
 * succeeds for it. On Linux a killed child of a killed shell goes to init (or a subreaper) and stays a zombie until that one collects it,
 * which can be a moment after the shell's own "close"; on macOS launchd collects it at once. So the state is read: "Z" (zombie) and "X"
 * (dead) count as gone, anything else (running, sleeping, stopped) counts as alive.
 */
const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  let state = "";
  try {
    // /proc/<pid>/stat is "pid (comm) S ...": the state letter comes after the last ")" (the name may hold spaces and brackets)
    state = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\)\s+/s, "").charAt(0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" && existsSync("/proc/self/stat")) return false; // /proc works and the process is not in it
    try {
      state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().charAt(0);
    } catch {
      return false; // ps finds no such process
    }
  }
  return state !== "" && state !== "Z" && state !== "X";
};
/** Waits up to `ms` for every pid to be gone (killed, and a zombie counts as gone). Returns the pids still alive then. */
const stillAlive = async (pids: number[], ms = 3000) => {
  const until = Date.now() + ms;
  let left = pids.filter(processAlive);
  while (left.length && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
    left = left.filter(processAlive);
  }
  return left;
};

const roots: string[] = [];
/** A fake repo root whose seed program is `body` (a shell script). The script gets the seed's arguments and environment. */
function fakeRoot(body: string) {
  const root = mkdtempSync(join(tmpdir(), "look-seed-test-"));
  roots.push(root);
  const bin = join(root, "apps/agent-worker/node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "tsx"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "tsx"), 0o755);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true });
});
const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => lines.push(l) };
};

describe("seedFixture", () => {
  it("passes when the seed passes, without a retry line", async () => {
    const root = fakeRoot("exit 0");
    const q = quiet();
    await seedFixture(root, ["--state", "done"], { env: { PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" }, log: q.log });
    expect(q.lines).toEqual([]);
  });

  it("tries once more after a failure, says so, and passes when the second try passes", async () => {
    const root = fakeRoot(`n="$0.count"; c=$(cat "$n" 2>/dev/null || echo 0); echo $((c+1)) > "$n"; [ "$c" -ge 1 ] && exit 0; echo boom >&2; exit 3`);
    const q = quiet();
    await seedFixture(root, ["--state", "done"], { env: { PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" }, log: q.log });
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0]).toMatch(/seed \(--state done\) failed: exit 3: boom; trying once more/);
  });

  it("fails after the second failure with both reasons", async () => {
    const root = fakeRoot("echo no-database >&2; exit 1");
    const q = quiet();
    await expect(seedFixture(root, ["--state", "done"], { label: "done", env: { PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" }, log: q.log })).rejects.toThrow(
      /the seed \(done\) failed twice: first exit 1: no-database; then exit 1: no-database/,
    );
    expect(q.lines).toHaveLength(1);
  });

  it("kills a seed that does not finish within the limit, with everything it started, and tries once more", async () => {
    const root = fakeRoot(`echo $$ >> "$0.pids"; sleep 30 & echo $! >> "$0.pids"; wait`);
    const q = quiet();
    await expect(seedFixture(root, ["--state", "done"], { label: "done", limitMs: 1500, env: { PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" }, log: q.log })).rejects.toThrow(
      /failed twice: first no answer in \d+ s \(killed\); then no answer in \d+ s \(killed\)/,
    );
    expect(q.lines[0]).toMatch(/failed: no answer in .* \(killed\); trying once more/);
    const pids = readFileSync(join(root, "apps/agent-worker/node_modules/.bin/tsx.pids"), "utf8").trim().split("\n").map(Number);
    expect(pids.length).toBeGreaterThanOrEqual(2); // a busy machine may kill a try before its shell wrote anything; each written pid is a shell or its sleep
    expect(await stillAlive(pids)).toEqual([]); // a pid that is still running after 3 s is a real survivor; a zombie is not
  }, 20_000); // two tries of 1.5 s, then up to 3 s of waiting: more than the default 5 s, so a survivor fails the check and does not run out of time

  it("does not run any seed for another stack without SEED_MONGODB_URL", async () => {
    const root = fakeRoot(`touch "$0.ran"`);
    await expect(seedFixture(root, ["--state", "done"], { env: { LOOK_API: "http://localhost:8010", PATH: process.env.PATH, SEED_BOOKS_DIR: "/b" } })).rejects.toThrow(/SEED_MONGODB_URL is not set/);
    expect(existsSync(join(root, "apps/agent-worker/node_modules/.bin/tsx.ran"))).toBe(false);
  });

  it("hands the seed SEED_MONGODB_URL and SEED_BOOKS_DIR, and none of the stack's own variables", async () => {
    const root = fakeRoot(`echo "$SEED_MONGODB_URL|$SEED_BOOKS_DIR|$PANELSUMMARY_DB_NAME|$MONGODB_URL|$DB_NAME" > "$0.env"`);
    await seedFixture(root, ["--state", "done"], {
      env: { LOOK_API: "http://localhost:8010", SEED_MONGODB_URL: "mongodb://127.0.0.1:27019", SEED_BOOKS_DIR: "/b", PATH: process.env.PATH, HOME: "/h", PANELSUMMARY_DB_NAME: "x", MONGODB_URL: "y", DB_NAME: "z" },
    });
    expect(readFileSync(join(root, "apps/agent-worker/node_modules/.bin/tsx.env"), "utf8").trim()).toBe("mongodb://127.0.0.1:27019|/b|||");
  });
});

describe("cleanSeedEnv", () => {
  it("leaves SEED_MONGODB_URL out when it is not set", () => {
    expect(Object.keys(cleanSeedEnv({ PATH: "/p", HOME: "/h", SEED_BOOKS_DIR: "/b" }))).not.toContain("SEED_MONGODB_URL");
  });
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pidsOf = (root: string) => {
  const f = join(root, "apps/agent-worker/node_modules/.bin/tsx.pids");
  return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(Number) : [];
};
const untilPids = async (root: string, n = 2) => {
  for (let i = 0; i < 200 && pidsOf(root).length < n; i++) await wait(50);
  expect(pidsOf(root).length).toBeGreaterThanOrEqual(n);
};
const untilDead = async (pids: number[]) => {
  expect(await stillAlive(pids)).toEqual([]);
};
const HUNG = `echo $$ >> "$0.pids"; sleep 60 & echo $! >> "$0.pids"; wait`;
const env = () => ({ PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" });

describe("a seed in flight is ended with the script that started it", { timeout: 30_000 }, () => {
  it("endSeeds ends a seed in flight with everything it started, and the seed does not try again", async () => {
    const root = fakeRoot(HUNG);
    const q = quiet();
    const run = seedFixture(root, ["--state", "done"], { label: "done", limitMs: 30_000, env: env(), log: q.log });
    const outcome = run.then(() => "passed", (e: Error) => e.message);
    await untilPids(root);
    const pids = pidsOf(root);
    await endSeeds();
    expect(await outcome).toMatch(/the seed \(done\) was stopped/);
    expect(q.lines).toEqual([]); // no "trying once more"
    await untilDead(pids);
    expect(pidsOf(root)).toEqual(pids); // no second try was started
  });

  it("a seed started after endSeeds runs as usual (the last seed of a run)", async () => {
    await endSeeds();
    const root = fakeRoot("exit 0");
    await seedFixture(root, ["--state", "done"], { env: env(), log: () => {} });
  });

  const runner = (root: string, tail: string) => {
    const file = join(root, "runner.mjs");
    writeFileSync(
      file,
      `import { seedFixture } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "../scripts/look/kit.mjs")).href)};
seedFixture(${JSON.stringify(root)}, ["--state", "done"], { env: { PATH: process.env.PATH, HOME: "/h", SEED_BOOKS_DIR: "/b" }, limitMs: 60000, log() {} }).catch(() => {});
${tail}`,
    );
    return file;
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    it(`a script stopped by ${signal} leaves no seed running`, async () => {
      const root = fakeRoot(HUNG);
      const child = spawn(process.execPath, [runner(root, "setInterval(() => {}, 1000);")], { stdio: "ignore" });
      const closed = new Promise<[number | null, string | null]>((r) => child.once("close", (code, sig) => r([code, sig])));
      await untilPids(root);
      const pids = pidsOf(root);
      child.kill(signal);
      const [code, sig] = await closed;
      expect(code === 128 + { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 }[signal] || sig === signal).toBe(true); // it still ends the way the signal says
      await untilDead(pids);
    });
  }

  it("a script that exits on its own leaves no seed running", async () => {
    const root = fakeRoot(HUNG);
    const child = spawn(process.execPath, [runner(root, "setTimeout(() => process.exit(0), 1500);")], { stdio: "ignore" });
    await untilPids(root);
    const pids = pidsOf(root);
    await new Promise((r) => child.once("close", r));
    await untilDead(pids);
  });

  it("a script with its own handler for the signal keeps running its handler (the seed is ended, the exit is the script's)", async () => {
    const root = fakeRoot(HUNG);
    const tail = `process.on("SIGTERM", () => { setTimeout(() => process.exit(7), 300); }); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, [runner(root, tail)], { stdio: "ignore" });
    const closed = new Promise<number | null>((r) => child.once("close", (code) => r(code)));
    await untilPids(root);
    const pids = pidsOf(root);
    child.kill("SIGTERM");
    expect(await closed).toBe(7);
    await untilDead(pids);
  });
});

describe("errorText and errorBlock", () => {
  it("print a console error whole, up to 2000 characters, and say what was cut", () => {
    const long = "x".repeat(2500);
    expect(errorText("short")).toBe("short");
    expect(errorText(long)).toHaveLength(2000 + " ... (500 more characters not shown)".length);
    expect(errorText(long).startsWith("x".repeat(2000))).toBe(true);
    expect(errorText(long)).toMatch(/\(500 more characters not shown\)$/);
    expect(errorText("y".repeat(2000))).toHaveLength(2000);
  });
  it("keeps the whole hydration text, with the attribute's name", () => {
    const msg = `A tree hydrated but some attributes of the server rendered HTML didn't match the client properties. ${"- data-attribute-name=\"x\" ".repeat(20)}`;
    expect(errorText(msg)).toContain("data-attribute-name");
    expect(errorText(msg)).toBe(msg);
  });
  it("puts each error on its own lines, indented, so no result line is mistaken for one", () => {
    expect(errorBlock([])).toBe("");
    const block = errorBlock(["first", "second\nline two"]);
    expect(block.startsWith("\n")).toBe(true);
    const lines = block.split("\n").slice(1);
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).toMatch(/^ {4}/);
    expect(lines[0]).toContain("first");
    expect(lines[2]).toContain("line two");
  });
  it("shows the first five errors and counts the rest", () => {
    const block = errorBlock(Array.from({ length: 8 }, (_, i) => `e${i}`));
    expect(block).toContain("e4");
    expect(block).not.toContain("e5");
    expect(block).toMatch(/3 more console errors/);
  });
});

describe("stackProblem (is this the stack and the seed that the check needs?)", () => {
  const happy = { id: HAPPY, title: "The Happy Prince and Other Tales", visibility: "public", undrawn: false, latest_edition: { id: "e", status: "completed_with_failures" } };
  const person = (role: string, handle: string) => ({ user: { role, handle }, signup: "open", google: true });
  const seen = (over: object) => ({
    guest: { user: null, signup: "open", google: true },
    owner: person("owner", "sample_owner"),
    member: person("member", "sample"),
    ids: { priv: PRIVATE_TITLE, privEdition: "e1", privJob: "j1", stopped: STOPPED_TITLE, stoppedEdition: "e2" },
    books: [{ ...happy, ...over }],
  });
  it("is content with a finished, public Happy Prince that is in the feed", () => {
    expect(stackProblem(seen({}))).toBeNull();
  });
  it("names an old seed at once: a book that is not in the feed is not there for a guest or a member", () => {
    expect(stackProblem(seen({ undrawn: true }))).toMatch(/not in the feed.*seed the fixture again/);
    expect(stackProblem(seen({ undrawn: undefined }))).toMatch(/not in the feed/); // a server that does not know the feed
  });
});
