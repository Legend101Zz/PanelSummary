"use client";

import { useRef, useState } from "react";
import { updateMe } from "@/lib/api";
import type { MeUser } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { Switch } from "@/components/ui";
import { isUnauthorized, saveError } from "@/components/account/saveError";
import { Saved } from "./Saved";
import styles from "./settings.module.css";

/**
 * Privacy: whether the manga this person makes start public (`default_visibility`). The switch answers at once, then sends the choice;
 * if that fails it goes back and says so. Each manga also has its own switch on its page.
 */
export function PrivacyPanel({ user, refresh }: { user: MeUser; refresh: () => Promise<void> }) {
  const [shown, setShown] = useState<boolean | null>(null); // null: what the server says
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const checked = shown ?? user.default_visibility === "public";

  async function change(next: boolean) {
    const mine = ++latest.current;
    setShown(next);
    setSaved(false);
    setError(null);
    try {
      const fresh = await updateMe({ default_visibility: next ? "public" : "private" });
      if (mine === latest.current) setShown(fresh.default_visibility === "public"); // what the server says, not what was asked
      await refresh(); // the rail foot and every other place follow the server's answer
      if (mine !== latest.current) return;
      setShown(null);
      setSaved(true);
    } catch (e) {
      if (mine !== latest.current) return;
      setShown(null); // back to what the server has
      if (isUnauthorized(e)) void refresh(); // nobody is signed in any more: Settings turns into the guest view
      setError(saveError(e));
    }
  }

  return (
    <>
      <Switch label={ACCOUNT.privacySwitch} checked={checked} onChange={(e) => void change(e.target.checked)} />
      <p className={styles.hint}>{ACCOUNT.privacyHint}</p>
      {error ? (
        <p className={styles.problem} role="alert">
          {error}
        </p>
      ) : null}
      <Saved text={saved && !error ? ACCOUNT.saved : ""} />
    </>
  );
}
