"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { onKeyGoing } from "@/lib/forgetKey";
import { stillHere, useMe } from "@/lib/me";
import { keyState, markTested, readKey, removeKeys, saveKey } from "@/lib/ownKey/keyStore";
import { PAIRS, type PairId } from "@/lib/ownKey/pairs";
import { testKey } from "@/lib/ownKey/testKey";
import { ownKeyWords, type KeySaid } from "@/lib/words";
import { useTakesFocus } from "@/components/book/FreePages";
import { BoltIcon, Button, CheckIcon, ChevronDownIcon, ClockIcon, CloseIcon, CoinsIcon, EyeIcon, LockIcon, Notice, ProblemIcon, cx } from "@/components/ui";
import { RemoveKey, takeKeyOut, type Removal } from "./RemoveKey";
import settings from "./settings.module.css";
import styles from "./OwnKeyForm.module.css";

/** The person's own model key: which model, and its key. `person` is the account id that the page was loaded for. The list of models is in pairs.ts. */
export function OwnKeyForm({ person }: { person: string }) {
  const pairs = Object.keys(PAIRS) as PairId[];
  const [pair, setPair] = useState(pairs[0]);
  const id = useId();
  return (
    <div className={styles.root}>
      <div className={settings.field}>
        <label htmlFor={id} className={settings.fieldLabel}>
          {ownKeyWords(PAIRS[pair].provider).model}
        </label>
        <div className={styles.model}>
          <select id={id} className={settings.inp} value={pair} onChange={(e) => setPair(e.target.value as PairId)}>
            {pairs.map((p) => (
              <option key={p} value={p}>
                {PAIRS[p].label}
              </option>
            ))}
          </select>
          <ChevronDownIcon size={18} />
        </div>
      </div>
      <KeyOfPair key={`${person} ${pair}`} person={person} pair={pair} />
    </div>
  );
}

const LOOK: Record<KeySaid, { tone: "needs" | "wait" | "info"; icon: ReactNode }> = {
  testing: { tone: "wait", icon: <ClockIcon /> },
  works: { tone: "info", icon: <CheckIcon strokeWidth={2.6} /> },
  wrong: { tone: "needs", icon: <CloseIcon strokeWidth={2.6} /> },
  "no-credit": { tone: "needs", icon: <CoinsIcon /> },
  limit: { tone: "needs", icon: <ClockIcon /> },
  unreachable: { tone: "needs", icon: <ProblemIcon /> },
  "no-storage": { tone: "needs", icon: <ProblemIcon /> },
  "not-sent": { tone: "needs", icon: <ProblemIcon /> },
  "not-saved": { tone: "needs", icon: <ProblemIcon /> },
};

/** What the panel shows. The key is not in it: what is typed is in the field alone, so that React keeps no copy of it. */
interface View {
  /** The key store has answered, or has failed to. */
  looked: boolean;
  /** This person has a key in this browser. Null: the browser does not say. */
  saved: boolean | null;
  /** The saved key was seen to work. */
  tested: boolean;
  /** "Use another key": the field is there beside a saved key. */
  another: boolean;
  /** There is something in the field. */
  typed: boolean;
  shown: boolean;
  said: KeySaid | null;
  removal: Removal;
}
const START: View = { looked: false, saved: null, tested: false, another: false, typed: false, shown: false, said: null, removal: null };

/** How long after "the key goes" the panel looks whether it went: the message comes just before the removal starts, and a look after that waits for its end. */
const LOOK_AGAIN = 1000;

/** Saves a key that works. A save that was told too late may be done all the same: then the key is there. An older key in its place does not count. */
async function keep(person: string, pair: PairId, key: string): Promise<void> {
  try {
    await saveKey(person, pair, key);
  } catch (e) {
    if ((await readKey(person, pair)) !== key) throw e;
  }
}

/**
 * The key of one pair. What is typed goes from the field into the test, and when MiniMax answers it, into this browser's key store; then the
 * field is emptied. A saved key is never put back into the field.
 */
export function KeyOfPair({ person, pair }: { person: string; pair: PairId }) {
  const w = ownKeyWords(PAIRS[pair].provider);
  const id = useId();
  const { refresh } = useMe();
  const field = useRef<HTMLInputElement>(null);
  const onPage = useRef(true);
  const [view, setView] = useState(START);
  const change = (part: Partial<View>) => setView((v) => ({ ...v, ...part }));
  const empty = () => {
    if (field.current) field.current.value = "";
  };

  useEffect(() => {
    onPage.current = true;
    keyState(person, pair).then(
      (s) => onPage.current && change({ looked: true, saved: s.saved, tested: s.tested_at !== null }),
      () => onPage.current && change({ looked: true, said: "no-storage" }),
    );
    // Somebody signs out, or removes the key, here or in another tab: nothing of it stays in this panel either. A moment later it looks again:
    // the removal can have failed, and the message can have come late, when this tab had saved a key after it. Then there is one to remove.
    let later = 0;
    const end = onKeyGoing(() => {
      empty();
      change({ saved: false, another: false, typed: false, shown: false, said: null });
      window.clearTimeout(later);
      later = window.setTimeout(() => {
        const left = (s: { saved: boolean; tested_at: string | null }) => s.saved && onPage.current && setView((v) => ({ ...v, saved: true, tested: s.tested_at !== null, another: v.another || v.typed }));
        keyState(person, pair).then(left, () => undefined);
      }, LOOK_AGAIN);
    });
    return () => {
      onPage.current = false;
      window.clearTimeout(later);
      end();
    };
  }, [person, pair]);

  useLayoutEffect(() => empty, []); // the person leaves with a key in the field: it does not stay behind in an element that is off the page

  const hasField = view.saved !== true || view.another;
  const testing = view.said === "testing";

  /** Tests what is in the field, or else the saved key. A typed key that works is saved, but not when nobody would see that it was. */
  async function test() {
    const typed = hasField ? (field.current?.value.trim() ?? "") : null;
    if (testing || typed === "") return;
    const job = { going: false, saving: false };
    const end = onKeyGoing(() => void (job.going = true));
    const over = () => job.going || !onPage.current;
    change({ said: "testing", removal: null });
    let said: KeySaid | "somebody else" | null = "no-storage";
    try {
      said = await run(typed, over, () => (job.saving = true));
    } catch {}
    end();
    if (job.going && job.saving) {
      // it was to go while it was being saved or noted, so it is taken out again; if that fails, there is still something to remove
      await removeKeys().catch(() => onPage.current && change({ saved: null, removal: "failed" }));
      return;
    }
    if (over()) return;
    if (said === "somebody else") await notHere();
    else if (said === null) change({ said, saved: false });
    else if (said !== "works") change({ said });
    else {
      empty();
      change({ said, saved: true, tested: true, another: false, typed: false, shown: false });
    }
  }

  /**
   * The test itself. Another tab can have signed this person out, and somebody else in: so our server is asked who is here before the key goes
   * out, and again just before it is saved under this account. Null: there is no saved key any more. It throws when this browser can't keep one.
   */
  async function run(typed: string | null, over: () => boolean, saving: () => void): Promise<KeySaid | "somebody else" | null> {
    const before = await stillHere(person);
    if (before !== "yes") return before === "no" ? "somebody else" : "not-sent";
    if (typed) await keyState(person, pair); // the browser must be able to keep a key, else this one goes out for nothing
    const key = typed ?? (await readKey(person, pair));
    if (!key || over()) return null;
    const answer = await testKey(pair, key);
    if (answer !== "works" || over()) return answer;
    if (typed) {
      const now = await stillHere(person);
      if (now !== "yes") return now === "no" ? "somebody else" : "not-saved";
      if (over()) return null;
      saving();
      await keep(person, pair, typed);
    }
    if (!over()) await markTested(person, pair, new Date().toISOString()).catch(() => undefined); // then the panel asks for another test after a reload
    return answer;
  }

  /** Somebody else is signed in now, or nobody: nothing of this person's key stays here, and the page turns into theirs. */
  async function notHere() {
    empty();
    change({ saved: false, another: false, typed: false, shown: false, said: null, removal: null });
    await refresh();
  }

  async function remove() {
    if (view.removal === "running") return;
    change({ removal: "running", said: null });
    const { gone, here } = await takeKeyOut(person, pair);
    if (!onPage.current) return;
    if (!here) await notHere();
    else change(gone ? { removal: "gone" } : { removal: "failed", saved: gone === null ? null : true });
  }

  const hint = view.said ? null : hasField ? (view.typed ? w.untested : w.empty) : view.tested ? null : w.untested;
  const [title, next] = view.said ? w.said[view.said] : ["", ""];
  const alert = view.said !== null && LOOK[view.said].tone === "needs";
  // the field and its button go when the key is saved: the words that say so take the focus they had
  const box = useTakesFocus(view.said === "works");
  const answer = view.said ? (
    <Notice boxRef={box} tone={LOOK[view.said].tone} icon={LOOK[view.said].icon} role={alert ? "alert" : undefined} className={styles.box}>
      <b>{title}</b>
      {next ? ` ${next}` : null}
    </Notice>
  ) : null;
  return (
    <>
      <div className={cx(settings.field, !view.looked && styles.held)} aria-hidden={!view.looked || undefined} data-own-key="">
        {view.saved ? (
          <div className={styles.saved}>
            <p className={styles.savedLine}>
              <CheckIcon size={20} strokeWidth={2.6} />
              {w.saved}
            </p>
            <div className={styles.row}>
              {view.another ? null : (
                <Button size="sm" iconStart={<BoltIcon size={20} />} disabled={testing} onClick={() => void test()}>
                  {w.test}
                </Button>
              )}
              <Button
                size="sm"
                aria-expanded={view.another}
                disabled={testing}
                onClick={() => {
                  empty();
                  change({ another: !view.another, typed: false, shown: false, said: null });
                }}
              >
                {w.another}
              </Button>
            </div>
          </div>
        ) : null}
        {hasField ? (
          <>
            <label htmlFor={id} className={settings.fieldLabel}>
              {w.field}
            </label>
            <div className={styles.row}>
              {/* No `value`: React would copy it into its state and into the page's markup. No `name` and no form: nothing here can be posted.
                  "one-time-code", not "off": Chrome does not heed "off" (nor "new-password") on a password field, and offers to save the key in the
                  person's Google account when the test is done. The data- marks say the same to the extensions of 1Password, LastPass and Bitwarden. */}
              <input
                ref={field}
                id={id}
                className={cx(settings.inp, styles.key)}
                type={view.shown ? "text" : "password"}
                placeholder={w.paste}
                autoComplete="one-time-code"
                data-1p-ignore=""
                data-lpignore="true"
                data-bwignore=""
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                readOnly={testing}
                aria-invalid={view.said === "wrong" || undefined}
                aria-describedby={hint ? `${id}-hint` : undefined}
                onChange={(e) => change({ typed: e.target.value.trim() !== "", said: null, removal: null })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat) void test();
                }}
              />
              <Button size="sm" className={styles.show} iconStart={<EyeIcon size={20} />} aria-controls={id} onClick={() => change({ shown: !view.shown })}>
                {view.shown ? w.hide : w.show}
              </Button>
              <Button variant="primary" className={styles.test} iconStart={<BoltIcon size={20} />} disabled={testing || !view.typed} onClick={() => void test()}>
                {w.test}
              </Button>
            </div>
          </>
        ) : null}
        {hint ? (
          <p id={`${id}-hint`} className={settings.hint}>
            {hint}
          </p>
        ) : null}
        <div role="status">{alert ? null : answer}</div>
        {alert ? answer : null}
      </div>

      <section aria-labelledby={`${id}-lives`} className={styles.lives}>
        <h3 id={`${id}-lives`} className={styles.livesTitle}>
          <LockIcon size={24} />
          {w.lives.title}
        </h3>
        <p>{w.lives.where}</p>
        <p>
          <b>{w.lives.only}</b> {w.lives.again}
        </p>
        <RemoveKey provider={PAIRS[pair].provider} offer={view.looked && view.saved !== false} removal={view.removal} onRemove={() => void remove()} />
      </section>
    </>
  );
}
