"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, getSamplePreview, installSample, listSamples, type SamplePreview } from "@/lib/api";
import { isSiteOwner, useMe } from "@/lib/me";
import { useOperatorHints } from "@/lib/operator";
import { offlineSentence, type SampleRunFacts } from "@/lib/words";
import { ANDERSEN_FACTS, ANDERSEN_SAMPLE_ID, ANDERSEN_TITLE } from "./sampleFacts";

/** The numbers of the screens, from the read-only preview. The same values the installed edition gives. */
export function factsFromPreview(p: SamplePreview): SampleRunFacts {
  return {
    pages: p.pages_accepted || p.page_total,
    firstPageSeconds: p.timings.first_page_seconds,
    firstIsPage1: p.timings.first_is_page_1,
    totalSeconds: p.timings.total_seconds,
    // the preview carries no money: it is open to everyone
    costUsd: null,
    estimate: { pages: p.estimate.estimated_manga_pages, firstPageMin: p.estimate.estimated_minutes.first_page, totalMin: p.estimate.estimated_minutes.total, costUsd: null },
  };
}

/** The ids of the installed public copy of the sample, from GET /samples (which gives them only when the copy is public). */
export interface SampleIds {
  book_id: string;
  edition_id: string;
}

/** Where the sample opens: the reader on a page, or the PDF viewer on a page of the source (which comes back to the reader). */
export function sampleHref(ids: SampleIds, opts: { page?: number; source?: number } = {}): string {
  const reader = `/books/${ids.book_id}/read?edition=${ids.edition_id}&page=${opts.page ?? 1}`;
  return opts.source ? `/books/${ids.book_id}/source?page=${opts.source}&from=${encodeURIComponent(reader)}` : reader;
}

/**
 * How a screen opens the sample for this person. Only the site owner installs it (a POST, as it always was): everybody
 * else, a member included, never sends one. With an installed public copy they get a link to its reader; without one the
 * screen shows the preview and nothing to open.
 */
export type SampleMode = "post" | "link" | "none";

export function sampleMode(siteOwner: boolean, ids: SampleIds | null): SampleMode {
  if (siteOwner) return "post";
  return ids ? "link" : "none";
}

/**
 * The mode before and after /auth/me answers: until it has said who this is, nothing is offered (no link, no button), whatever
 * GET /samples said. A public copy's link must not come first.
 */
export function sampleModeFor(meStatus: string, siteOwner: boolean, ids: SampleIds | null): SampleMode {
  return meStatus === "ready" ? sampleMode(siteOwner, ids) : "none";
}

/**
 * Whether the row of "Read a sample" keeps its room (an empty hidden box of the button's size). Server request state only, never the
 * remembered view: for everyone while GET /samples has not answered; once it has, only while /auth/me is still unanswered AND the answer
 * gave a public copy (a button or link then comes). No public copy: the room is dropped.
 */
export function sampleRoomHeld(o: { listed: boolean; ids: SampleIds | null; meStatus: string }): boolean {
  if (!o.listed) return true;
  return o.ids !== null && o.meStatus === "loading";
}

/**
 * The built-in sample. It reads GET /samples/{id}/preview: nothing is installed when a screen opens, so the first run
 * still replaces the empty shelf. For the site owner, `open` installs the sample (safe to repeat, no model call) ONLY when
 * they click, then opens the reader at page 1 (or the PDF viewer, when `source` is given). For everyone else it is a link
 * to the installed public copy, or nothing (see sampleMode).
 */
export function useSample() {
  const router = useRouter();
  const me = useMe();
  const hints = useOperatorHints();
  // the installed public copy: null until known, and when there is none
  const [ids, setIds] = useState<SampleIds | null>(null);
  // GET /samples has answered (or failed): until then the row of "Read a sample" holds its room
  const [listed, setListed] = useState(false);
  // undefined: loading, null: could not be read
  const [preview, setPreview] = useState<SamplePreview | null | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getSamplePreview(ANDERSEN_SAMPLE_ID)
      .then((p) => alive && setPreview(p))
      .catch(() => alive && setPreview(null));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    listSamples()
      .then((list) => {
        const mine = list.find((s) => s.id === ANDERSEN_SAMPLE_ID);
        if (!alive) return;
        if (mine?.installed && mine.book_id && mine.edition_id) setIds({ book_id: mine.book_id, edition_id: mine.edition_id });
        setListed(true);
      })
      .catch(() => alive && setListed(true));
    return () => {
      alive = false;
    };
  }, []);

  const mode = sampleModeFor(me.status, isSiteOwner(me), ids);

  const open = useCallback(
    async (opts: { page?: number; source?: number } = {}) => {
      // only the site owner installs the sample: for everyone else this is never a POST, whoever calls it
      if (mode !== "post") return;
      setOpening(true);
      setError(null);
      try {
        const r = await installSample(ANDERSEN_SAMPLE_ID);
        router.push(sampleHref(r, opts));
      } catch (e) {
        setOpening(false);
        setError(e instanceof ApiError && e.status === 0 ? offlineSentence(hints) : e instanceof ApiError ? `The sample could not be opened. ${e.message}` : "The sample could not be opened.");
      }
    },
    [router, mode, hints],
  );

  return {
    preview,
    title: preview?.title ?? ANDERSEN_TITLE,
    facts: preview ? factsFromPreview(preview) : ANDERSEN_FACTS,
    book: { pdfPages: preview?.pdf_pages ?? 22, sections: preview?.sections ?? 4 },
    live: !!preview,
    svg: preview?.cover_svg ?? null,
    opening,
    error,
    mode,
    /** We do not know yet who this is: the site owner's "Read a sample" button may come, so a screen can keep its room. */
    asking: me.status === "loading",
    /** The row keeps an empty room of the button's size: GET /samples has not answered, or it gave a copy and /auth/me has not. */
    held: sampleRoomHeld({ listed, ids, meStatus: me.status }),
    /** A link to the sample's reader (or source), only when `mode` is "link"; null otherwise. */
    hrefFor: (opts: { page?: number; source?: number } = {}): string | null => (mode === "link" && ids ? sampleHref(ids, opts) : null),
    open,
  };
}
