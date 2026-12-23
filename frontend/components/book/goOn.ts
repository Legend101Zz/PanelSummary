// Who draws: PanelSummary's key (a member's free pages, or the site owner's) or the person's own. No React, no fetch. The server names the lanes in
// which a manga may go on (`go_on_lanes`); the page adds only whether this browser has the key.
import type { EditionDetail, GoOn, Lane, OwnKeyStart, ProviderStop, WhoPays } from "../../lib/api";
import type { DrawWith } from "../../lib/prefs";
import { OWN_KEY } from "../../lib/words";
import type { KeyHere, Relay } from "../relay/RelayProvider";
import { blockOf, blockRow, type FreeBlock, type FreeRefusal } from "./freeLogic";

/** What stands where the own key would draw. "look": this browser has not said yet whether it has a key, and the place is held. `said`: the reason is the answer to a press. */
export type OwnWay = { does: "draw" | "add" | "check" | "look" } | { does: "wait"; why: FreeBlock; said?: boolean };

/** The ways on with a manga that rests. */
export interface Ways {
  /** On the person's own key; null: not offered. */
  own: OwnWay | null;
  /** On PanelSummary's key. Why it can't be pressed now is the page's `free.block`. */
  ours: boolean;
  /** The main one: its control is the orange one. */
  first: "own" | "ours";
}
export const ONLY_OURS: Ways = { own: null, ours: true, first: "ours" };

const isOwn = (r: FreeRefusal | null): r is FreeRefusal => r?.lane === "own_key";

/**
 * Where a run at work on the own key is drawn from. Null: not known, and nothing is said. A key here says "here" only while this tab has its line to our
 * server; and no key here says "elsewhere", but not of the run that stopped here just now because its key was taken out.
 */
export function drawsFrom(relay: Pick<Relay, "state" | "key" | "stoppedHere">, edition: string): "here" | "elsewhere" | null {
  if (relay.key.saved) return relay.state === "off" ? null : "here";
  return relay.key.saved === false && relay.stoppedHere !== edition ? "elsewhere" : null;
}

export function waysOn(o: {
  lanes: Lane[] | null | undefined;
  /** The lane of the newest run. It says whose words the page tells; it opens no way. */
  lane: Lane | null | undefined;
  stop: Pick<ProviderStop, "code" | "at"> | null;
  goOn: GoOn | null | undefined;
  key: KeyHere;
  refused: FreeRefusal | null;
  /** The reason why ours can't go on is on the page. */
  oursBlocked: boolean;
}): Ways {
  if (!o.lanes) return ONLY_OURS;
  if (o.lanes.length === 0) return { own: { does: "wait", why: (o.goOn && blockOf(o.goOn)) ?? blockOf({ can_start: false, code: null, message: null, resets_at: null })! }, ours: false, first: "own" };
  const ours = o.lanes.some((l) => l !== "own_key");
  if (!o.lanes.includes("own_key")) return { own: null, ours, first: "ours" };
  const named = o.lanes[0] === "own_key"; // then `go_on` is about it
  const main = named || o.lane === "own_key";
  const own = ownWay(o, named, main);
  return { own, ours, first: own && (main || o.oursBlocked) ? "own" : "ours" };
}

function ownWay(o: { stop: Pick<ProviderStop, "code" | "at"> | null; goOn: GoOn | null | undefined; key: KeyHere; refused: FreeRefusal | null }, named: boolean, main: boolean): OwnWay | null {
  if (isOwn(o.refused)) return { does: "wait", why: o.refused.block, said: true };
  const why = named && o.goOn ? blockOf(o.goOn) : null;
  if (why) return { does: "wait", why };
  if (!main) return o.key.saved && o.key.tested_at ? { does: "draw" } : null;
  if (o.key.saved === null) return { does: "look" };
  if (!o.key.saved) return { does: "add" };
  if (o.stop?.code !== "OWN_KEY_WRONG") return { does: "draw" };
  // another key, or the same one after all: it was tested after the stop
  const tested = !!o.key.tested_at && !!o.stop.at && Date.parse(o.key.tested_at) > Date.parse(o.stop.at);
  return { does: tested ? "draw" : "check" };
}

/** What the edition says about the reason of a refused press: null when its word is about the other lane, and then the refusal ends by itself (refusalAfter). */
export const goOnAnswer = (r: FreeRefusal, e: Pick<EditionDetail, "go_on" | "go_on_lanes">): GoOn | null | undefined => (isOwn(r) === (e.go_on_lanes?.[0] === "own_key") ? e.go_on : null);

/** What a press sends about who pays. Of an own key: the lane and the model, always, and never the key. */
export const whoPays = (lane: Lane, pair?: string): WhoPays => (lane === "own_key" ? { lane, pair } : { lane });

/** Where there is room for one button (Draw this page again in each row, Draw the pages in the phone bar): on whose key, or the sentence that stands in its place. */
export function oneWay(w: Ways): "own" | "ours" | string {
  if (w.first === "ours" || !w.own) return "ours";
  switch (w.own.does) {
    case "draw":
      return "own";
    case "add":
    case "look":
      return OWN_KEY.noKey;
    case "check":
      return OWN_KEY.stopped("OWN_KEY_WRONG", 0, 0).title;
    case "wait":
      return blockRow(w.own.why)!;
  }
}

// ---- a new manga ---------------------------------------------------------------------------------------------------------------

/** On whose key a new manga is drawn. `start` is the estimate's word about the own key: undefined while it is not known, null when it can't be. */
export const newMangaBy = (o: { may: boolean; choice: DrawWith; start: OwnKeyStart | null | undefined }): DrawWith => (o.may && o.choice === "own" && o.start !== null ? "own" : "ours");

/** May a new manga start on the own key: "wait" holds the button's place while something is not known. */
export function ownDoor(o: { key: KeyHere; estimate: boolean; refused: FreeRefusal | null }): "open" | "wait" | "no-key" | FreeBlock {
  if (isOwn(o.refused)) return o.refused.block;
  if (o.key.saved === false) return "no-key";
  return o.key.saved === null || !o.estimate ? "wait" : "open";
}
