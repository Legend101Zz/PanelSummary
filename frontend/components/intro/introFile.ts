import type { ComponentType } from "react";
import type { FilmProps } from "./Film";

/** What does not come in this time is not waited for. */
export const LIMIT_MS = 4000;

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer = 0;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("The intro took too long.")), LIMIT_MS);
  });
  return Promise.race([work, late]).finally(() => window.clearTimeout(timer));
}

export interface Intro {
  Film: ComponentType<FilmProps>;
  /** The address of the example, null when there is none. It never fails, and the film does not wait for it. */
  example: Promise<string | null>;
}

/**
 * The film, with its style in it, and its pictures are files of their own, so that a page that can show it is hardly larger. Asked for only for somebody who
 * gets the film: with it goes one question to the server, for the example. It fails when the film cannot begin in time; the next call tries again.
 */
export async function loadIntro(): Promise<Intro> {
  const example = inTime(import("./example").then((file) => file.exampleHref())).catch(() => null);
  const Film = await inTime(
    import("./Film").then(async (file) => {
      await file.ready();
      return file.Film;
    }),
  );
  return { Film, example };
}
