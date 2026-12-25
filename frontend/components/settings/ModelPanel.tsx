"use client";

import { useState } from "react";
import type { FreeState } from "@/lib/api";
import { isMember, mayUseOwnKey, useMe } from "@/lib/me";
import { drawWith, setDrawWith, type DrawWith } from "@/lib/prefs";
import { DRAW_WITH, keyLetGo, MODEL_KEY, WHO_DRAWS } from "@/lib/words";
import type { PairId } from "@/lib/ownKey/pairs";
import { useTakesFocus } from "@/components/book/FreePages";
import { useFree } from "@/components/book/useFree";
import { ChoiceCard, KeyIcon, Notice, TickMeter, TicketIcon } from "@/components/ui";
import { KeyLeft } from "./KeyLeft";
import { OwnKeyForm } from "./OwnKeyForm";
import styles from "./ModelPanel.module.css";

/**
 * Settings, "Model and key" (a person who can make manga): the free pages as the server counts them now, whose key draws, and a key of their own.
 * `keyLeft` (useKeyLeft): the person may not use a key of their own now, and still has one in this browser. That can be all there is to say.
 * `letGo` (LetGo): this panel held a key of somebody who is not signed in any more. That can be all there is to say too, to whoever is here now.
 */
export function ModelPanel({ keyLeft = null, letGo = null }: { keyLeft?: PairId | null; letGo?: { typed: boolean } | null }) {
  const me = useMe();
  const member = isMember(me) && me.canMake;
  const own = mayUseOwnKey(me);
  const { state } = useFree(member, false);
  return (
    <>
      {letGo ? <LetGoNotice typed={letGo.typed} /> : null}
      {/* the choice in it is read again when another account is here: signing out has set it back */}
      {member || own ? <ModelPanelView key={me.user?.id} state={state} member={member} person={own ? (me.user?.id ?? null) : null} /> : null}
      {keyLeft && !own && me.user ? <KeyLeft key={`left ${me.user.id}`} person={me.user.id} pair={keyLeft} /> : null}
    </>
  );
}

/** Why the key that was typed here is gone. It takes the focus that the button had which was pressed. */
export function LetGoNotice({ typed }: { typed: boolean }) {
  return (
    <Notice boxRef={useTakesFocus(true)} tone="needs" role="alert" className={styles.letGo}>
      {keyLetGo(typed)}
    </Notice>
  );
}

/**
 * `state` null: the numbers are not known (they are asked again when the page opens). Then the meter's place is held and no number is shown.
 * `member` false: the site owner, who has no free pages. `person`: the account that may use a key of its own here; null: nobody may, and nothing speaks of one.
 */
export function ModelPanelView({ state, member, person }: { state: FreeState | null; member: boolean; person: string | null }) {
  // read at once: this panel is never in the server's page, which does not know who is signed in
  const [who, setWho] = useState(drawWith);
  const choose = (choice: DrawWith) => {
    setWho(choice);
    setDrawWith(choice);
  };
  return (
    <div className={styles.root}>
      {member ? (
        <>
          {state ? (
            <TickMeter left={state.left} limit={state.limit} />
          ) : (
            <div className={styles.room} aria-hidden="true" data-reserve="meter">
              <TickMeter left={0} limit={0} />
            </div>
          )}
          <p>
            {MODEL_KEY.ours}
            {person ? ` ${MODEL_KEY.own}` : null}
          </p>
        </>
      ) : null}
      {person ? (
        <>
          <fieldset className={styles.who}>
            <legend>{DRAW_WITH}</legend>
            <div className={styles.cards}>
              <ChoiceCard name="draw-with" value="ours" checked={who === "ours"} onChange={() => choose("ours")} icon={member ? <TicketIcon /> : <KeyIcon />} title={member ? WHO_DRAWS.free.title : WHO_DRAWS.site.title}>
                {member ? WHO_DRAWS.free.text(state) : WHO_DRAWS.site.text}
              </ChoiceCard>
              <ChoiceCard name="draw-with" value="own" checked={who === "own"} onChange={() => choose("own")} icon={<KeyIcon />} title={WHO_DRAWS.own.title}>
                {WHO_DRAWS.own.text}
              </ChoiceCard>
            </div>
          </fieldset>
          {who === "own" ? <OwnKeyForm person={person} /> : null}
        </>
      ) : null}
    </div>
  );
}
