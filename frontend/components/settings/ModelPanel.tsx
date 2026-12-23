"use client";

import type { FreeState } from "@/lib/api";
import { isMember, mayUseOwnKey, useMe } from "@/lib/me";
import { MODEL_KEY } from "@/lib/words";
import { useFree } from "@/components/book/useFree";
import { TickMeter } from "@/components/ui";
import styles from "./ModelPanel.module.css";

/** Settings, "Model and key" (a member who can make manga): the free pages as the server counts them now, and whose key draws with them. */
export function ModelPanel() {
  const me = useMe();
  const { state } = useFree(isMember(me), false);
  return <ModelPanelView state={state} ownKey={mayUseOwnKey(me)} />;
}

/** `state` null: the numbers are not known (they are asked again when the page opens). Then the meter's place is held and no number is shown. */
export function ModelPanelView({ state, ownKey = false }: { state: FreeState | null; ownKey?: boolean }) {
  return (
    <div className={styles.root}>
      <p>
        {MODEL_KEY.ours}
        {ownKey ? ` ${MODEL_KEY.own}` : null}
      </p>
      {state ? (
        <TickMeter left={state.left} limit={state.limit} />
      ) : (
        <div className={styles.room} aria-hidden="true" data-reserve="meter">
          <TickMeter left={0} limit={0} />
        </div>
      )}
    </div>
  );
}
