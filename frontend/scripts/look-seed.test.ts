// The look scripts' seed call (scripts/look/kit.mjs `seedFixture`): a limit for each try, one more try with a printed line, a plain failure
// after the second, and no seed at all when the script is aimed at another stack without its database. The seed program is replaced by a
// small shell script in a temporary folder, so no database is touched.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs module, not typed
import { cleanSeedEnv, seedFixture } from "../../scripts/look/kit.mjs";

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
    for (const pid of pids) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }
  });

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
