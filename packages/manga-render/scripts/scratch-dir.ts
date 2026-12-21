/**
 * Where the calibration and sheet scripts find saved runs, and where they write by default.
 * No path of any computer is written in a script: the saved runs come from an environment
 * variable, and output goes to a folder under the system's temporary folder.
 */
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * The folder that holds the saved runs (the one with `acceptance/`, `experiments/`, `launch/`,
 * `v02/` and `v03/` inside). Set SCRATCH_DIR. Stops with a clear message when it is not set.
 */
export function scratchDir(): string {
  const dir = process.env.SCRATCH_DIR;
  if (!dir) {
    console.error(
      "SCRATCH_DIR is not set. Set it to the folder that holds the saved runs " +
        "(the one with acceptance/, experiments/, launch/, v02/ and v03/ inside).",
    );
    process.exit(1);
  }
  return dir;
}

/** The default output folder of a script: <system temp>/manga-render/<name>. */
export function defaultOut(name: string): string {
  return path.join(tmpdir(), "manga-render", name);
}
