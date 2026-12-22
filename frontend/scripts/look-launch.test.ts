// The look scripts' Chrome launch (scripts/look/kit.mjs `launchChrome`, scripts/look/chrome-quiet.sh): Chrome is started through a small
// wrapper that sends its stdout and stderr to /dev/null, so Google's updater (which inherits them) cannot hold Playwright's browser.close().
// Playwright is replaced by a fake, so no Chrome is needed (this runs in CI on Linux).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error a plain .mjs module, not typed
import { launchChrome } from "../../scripts/look/kit.mjs";

const LOOK_DIR = fileURLToPath(new URL("../../scripts/look", import.meta.url));
const fakeChromium = () => ({ launch: vi.fn(async (options: Record<string, unknown>) => ({ fake: true, options })) });

describe("launchChrome", () => {
  it("launches once, through chrome-quiet.sh, headless, without a channel", async () => {
    const chromium = fakeChromium();
    await launchChrome({}, chromium);
    expect(chromium.launch).toHaveBeenCalledTimes(1);
    const options = chromium.launch.mock.calls[0][0];
    expect(String(options.executablePath).endsWith("scripts/look/chrome-quiet.sh")).toBe(true);
    expect(String(options.executablePath).startsWith("/")).toBe(true);
    expect(options.headless).toBe(true);
    expect("channel" in options).toBe(false);
  });

  it("passes the caller's options through and still sets the executablePath", async () => {
    const chromium = fakeChromium();
    await launchChrome({ handleSIGINT: false, args: ["--disable-gpu"] }, chromium);
    const options = chromium.launch.mock.calls[0][0];
    expect(options.handleSIGINT).toBe(false);
    expect(options.args).toEqual(["--disable-gpu"]);
    expect(String(options.executablePath).endsWith("scripts/look/chrome-quiet.sh")).toBe(true);
    expect("channel" in options).toBe(false);
  });
});

describe("chrome-quiet.sh", () => {
  const path = join(LOOK_DIR, "chrome-quiet.sh");
  it("is executable by its owner", () => {
    expect(statSync(path).mode & 0o100).toBeTruthy();
  });
  it("is a POSIX shell script that execs Chrome with stdout and stderr sent to /dev/null", () => {
    const text = readFileSync(path, "utf8");
    expect(text.startsWith("#!/bin/sh")).toBe(true);
    expect(text).toContain("exec ");
    expect(text).toContain(">/dev/null 2>&1");
  });
});

describe("the look scripts", () => {
  it('none but quiet-launch-check.mjs launches Chrome with channel: "chrome"', () => {
    const offenders = readdirSync(LOOK_DIR)
      .filter((f) => f.endsWith(".mjs") && f !== "quiet-launch-check.mjs")
      .filter((f) => /channel:\s*["']chrome["']/.test(readFileSync(join(LOOK_DIR, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
