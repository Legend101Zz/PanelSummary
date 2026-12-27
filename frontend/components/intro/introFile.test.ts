import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SampleInfo } from "@/lib/api";
import { loadIntro } from "./introFile";

/** What the film's own file does: how `ready` and the server's list of samples answer. */
const film = vi.hoisted(() => ({ ready: async () => undefined as void, samples: async () => [] as unknown[] }));
vi.mock("./Film", () => ({ Film: () => null, ready: () => film.ready() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<object>()), listSamples: () => film.samples() }));

const never = () => new Promise<never>(() => undefined);
const SAMPLE: SampleInfo = { id: "andersen", title: "Four Tales", installed: true, book_id: "s1", edition_id: "e1" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  Object.assign(film, { ready: async () => undefined, samples: async () => [SAMPLE] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** How it ends: "came", or why not. */
const end = (load: Promise<unknown>) => load.then(() => "came", (e: Error) => e.message);

describe("loading the film", () => {
  it("gives the film once its pictures can be drawn, and the address of the example", async () => {
    let drawn = () => undefined as void;
    let load!: ReturnType<typeof loadIntro>;
    await new Promise<void>((begins) => {
      film.ready = () => new Promise((resolve) => void ((drawn = resolve), begins()));
      load = loadIntro();
    });
    let came = false;
    void load.then(() => (came = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(came).toBe(false);
    drawn();
    const { Film, example } = await load;
    expect(Film).toBeTypeOf("function");
    expect(await example).toBe("/books/s1/read?edition=e1&page=1");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails after 4 s, and at once when a picture is lost", async () => {
    film.ready = never;
    const late = end(loadIntro());
    await vi.advanceTimersByTimeAsync(3999);
    expect(await Promise.race([late, Promise.resolve("still waiting")])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(await late).not.toBe("came");
    film.ready = async () => {
      throw new Error("lost");
    };
    expect(await end(loadIntro())).toBe("lost");
    film.ready = async () => undefined; // the next one tries again
    expect(await end(loadIntro())).toBe("came");
  });

  it("does not wait for the example: a list that is late or lost, or has no public copy, is a film without that button", async () => {
    film.samples = never;
    const { example } = await loadIntro();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await example).toBeNull();
    const lists: (() => Promise<unknown[]>)[] = [
      async () => {
        throw new Error("no line");
      },
      async () => [],
      async () => [{ ...SAMPLE, installed: false, book_id: undefined, edition_id: undefined }],
      async () => [{ ...SAMPLE, id: "another" }],
    ];
    for (const list of lists) {
      film.samples = list;
      expect(await (await loadIntro()).example).toBeNull();
    }
  });
});
