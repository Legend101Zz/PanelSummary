"use client";

import type { BookDetail, EditionDetail } from "@/lib/api";
import { FREE_COSTS_NOTHING, OWN_KEY, PAID_AGAIN, WITH_OURS, freeUses, readableReason, scopeLabel, stageLine } from "@/lib/words";
import { Button, Disclosure, EstimatePanel, Notice, PaidButton, PencilIcon, StepList, formatCount, formatUsd } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import { ONLY_OURS, type Ways } from "./goOn";
import { AddKeyButton, NoKeyLine } from "./OwnKeyRun";
import { OwnEstimate } from "./OwnEstimate";
import type { Pending } from "./RunPanel";
import { START_NOTE_ID, type StartNote } from "./startCheck";
import styles from "./Book.module.css";

const CAST_SHOWN = 12;
const money = (low: number, high: number) => (Math.abs(high - low) < 0.005 ? `about ${formatUsd(low)}` : `about ${formatUsd(low)} to ${formatUsd(high)}`);

/**
 * 6B, review the plan (#49), in the B look (no frame of its own: the panel, the estimate block and the step list of the
 * other states). The run waits after the plan. The viewer sees the page count, what was spent, what drawing will cost,
 * the cast, one line per page and what the plan leaves out. "Draw the pages" starts the drawing; "Stop" ends the run.
 */
export function PlanReview({
  book,
  edition: e,
  pending,
  actionError,
  stopError = null,
  held = false,
  note = null,
  narrow,
  onApprove,
  onStop,
  free = null,
  ways = ONLY_OURS,
}: {
  book: BookDetail;
  edition: EditionDetail;
  pending: Pending;
  actionError: string | null;
  /** A Stop the server did not take: always shown, next to the check's note. */
  stopError?: string | null;
  /** The page is finding out whether the drawing started (startCheck.ts): Draw the pages is off, and the words of the check show with the error. */
  held?: boolean;
  note?: StartNote | null;
  narrow: boolean;
  /** On whose key: PanelSummary's, or the person's own. */
  onApprove: (on?: "own" | "ours") => void;
  onStop: () => void;
  /** A member's free pages: what the drawing uses, and why it cannot start (`block`). Null for the site owner. */
  free?: FreeView | null;
  /** A plan that the person's own key made is drawn on that key. */
  ways?: Ways;
}) {
  const total = e.page_total || e.pages.length;
  const cast = e.book?.cast ?? [];
  const claims = new Map((e.book?.claims ?? []).map((c) => [c.id, c.text]));
  const omitted = e.plan_omitted ?? [];
  const spent = e.totals.cost_usd;
  const draw = e.draw_estimate_usd;
  const busy = pending === "approve";
  const scope = scopeLabel(e.scope, book.sections.length);
  const own = ways.first === "own" ? ways.own : null;
  const block = own ? (own.does === "wait" ? own.why : null) : (free?.block ?? null);
  // the free pages can't draw it, so the own key would: the reason stands over that button
  const ranOut = own && !block && e.lane !== "own_key" ? (free?.block ?? null) : null;
  // of a plan with more pages than are left, only the first ones are drawn
  const uses = free?.state ? Math.min(free.state.left, total) : total;
  const rows = [{ label: "Spent so far", value: `about ${formatUsd(spent)}` }];
  if (draw) rows.push({ label: "To draw the pages", value: money(draw.low, draw.high) });

  return (
    <>
      <div className={styles.panel}>
        {scope ? <p className={styles.kick}>{scope}</p> : null}
        <h2 className={styles.headline}>{stageLine("awaiting_plan_review", e.pages, total)}</h2>
        <StepList className={styles.steps} steps={["Reading the book", "Planning the pages", "Checking the plan", "Drawing the pages"].map((label) => ({ label }))} current={2} />
        <p className={styles.reviewLead}>Nothing is drawn yet. Look at the plan{block ? "." : ", then draw the pages."}</p>
      </div>
      {own ? <OwnEstimate tab="Estimate to draw" money={e.own_draw_estimate_usd ?? null} spent={e.own_key_cost_usd ?? 0} /> : null}
      {block ? (
        <FreeReason block={block} view={{ state: null, now: 0, ...free, block, said: own?.does === "wait" ? !!own.said : !!free?.said }} />
      ) : own ? (
        <>
          {ranOut ? <FreeReason block={ranOut} view={{ state: null, now: 0, said: false, ...free, block: ranOut }} /> : null}
          {own.does === "add" ? <NoKeyLine /> : null}
        </>
      ) : free ? (
        <p className={styles.reviewUses}>
          <b>{freeUses(uses, free.state?.left ?? null)}</b> {FREE_COSTS_NOTHING}
        </p>
      ) : (
        <EstimatePanel className={styles.estimate} tab="Estimate to draw" rows={rows} basis="Estimates, not a bill." />
      )}
      {stopError ? (
        <Notice tone="needs" role="alert">
          {stopError}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice tone="needs" role="alert">
          {actionError}
        </Notice>
      ) : note ? (
        <Notice tone={note.tone} id={START_NOTE_ID}>
          {note.text}
        </Notice>
      ) : null}
      <div className={styles.actions}>
        {own?.does === "add" || own?.does === "check" ? <AddKeyButton check={own.does === "check"} /> : null}
        {narrow || block || (own && own.does !== "draw") ? null : (
          // another payer is a new button, with other words and a new guard
          <PaidButton key={own ? "own" : "ours"} again={PAID_AGAIN.draw} variant="primary" size="lg" iconStart={<PencilIcon size={22} />} onClick={() => onApprove(own ? "own" : "ours")} loading={busy} disabled={pending === "cancel" || held}>
            {busy ? "Starting" : own ? OWN_KEY.drawOwn : "Draw the pages"}
          </PaidButton>
        )}
        {own && own.does !== "draw" && ways.ours && !free?.block ? (
          <PaidButton again={PAID_AGAIN.draw} variant="secondary" size="lg" onClick={() => onApprove("ours")} loading={busy} disabled={pending === "cancel" || held}>
            {WITH_OURS[free ? "free" : "owner"].draw}
          </PaidButton>
        ) : null}
        <Button variant="secondary" size="sm" className={styles.keepSize} onClick={onStop} loading={pending === "cancel"} disabled={busy}>
          {pending === "cancel" ? "Stopping" : "Stop"}
        </Button>
      </div>

      <div className={styles.review}>
        {e.book?.logline ? (
          <section aria-labelledby="review-logline">
            <h2 id="review-logline" className={styles.reviewHead}>
              The story in one line
            </h2>
            <p className={styles.logline}>{e.book.logline}</p>
          </section>
        ) : null}
        {cast.length > 0 ? (
          <section aria-labelledby="review-cast">
            <h2 id="review-cast" className={styles.reviewHead}>
              Cast
            </h2>
            <ul className={styles.castList}>
              {cast.slice(0, CAST_SHOWN).map((c) => (
                <li key={c.id}>
                  <strong>{c.name}</strong>
                  {c.role ? `: ${c.role}` : ""}
                </li>
              ))}
            </ul>
            {cast.length > CAST_SHOWN ? (
              <Disclosure label={`${formatCount(cast.length - CAST_SHOWN)} more ${cast.length - CAST_SHOWN === 1 ? "character" : "characters"}`}>
                <ul className={styles.castList}>
                  {cast.slice(CAST_SHOWN).map((c) => (
                    <li key={c.id}>
                      <strong>{c.name}</strong>
                      {c.role ? `: ${c.role}` : ""}
                    </li>
                  ))}
                </ul>
              </Disclosure>
            ) : null}
          </section>
        ) : null}

        <section aria-labelledby="review-pages">
          <h2 id="review-pages" className={styles.reviewHead}>
            The plan, page by page
          </h2>
          <ol className={styles.beatList}>
            {e.pages.map((p) => (
              <li key={p.page_number}>
                <span className={styles.beatNum}>{String(p.page_number).padStart(2, "0")}</span>
                <span>{p.beat}</span>
              </li>
            ))}
          </ol>
        </section>

        {omitted.length > 0 ? (
          <section aria-labelledby="review-omitted">
            <h2 id="review-omitted" className={styles.reviewHead}>
              Left out on purpose
            </h2>
            <ul className={styles.omittedList}>
              {omitted.map((o) => (
                <li key={o.claim}>
                  <strong>{claims.get(o.claim) ?? "A key point of the book"}</strong>
                  <span>Reason: {o.reason ? readableReason(o.reason, claims) : "No reason was given."}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  );
}

/** The one primary action of the review on a phone, for the bottom bar. */
export function PlanReviewBarButton({ pending, onApprove, held = false, own = false }: { pending: Pending; onApprove: () => void; held?: boolean; own?: boolean }) {
  const busy = pending === "approve";
  return (
    // sm (44 px), as the run bar's buttons: the bar keeps one height from the plan to the drawing, so it covers one band
    <PaidButton again={PAID_AGAIN.draw} variant="primary" size="sm" fullWidth onClick={onApprove} loading={busy} disabled={pending === "cancel" || held}>
      {busy ? "Starting" : own ? OWN_KEY.drawOwn : "Draw the pages"}
    </PaidButton>
  );
}
