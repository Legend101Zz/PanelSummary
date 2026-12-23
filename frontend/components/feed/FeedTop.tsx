"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useMe } from "@/lib/me";
import { SIGN_IN } from "@/lib/words";
import { useSignIn } from "@/components/account/SignInProvider";
import { homeHref } from "@/components/shell/nav";
import { IconButton, Mark, PersonIcon } from "@/components/ui";
import styles from "./feed.module.css";

/**
 * The line above the page on a phone (the rail has all this on a desktop): the mark, the buttons between manga (`children`), and Sign in for a guest
 * where anyone may sign in, as in the rail. Before we know who this is, Sign in has an empty place, so the buttons beside it stay where they are.
 */
export function FeedTop({ children }: { children?: ReactNode }) {
  const me = useMe();
  const signIn = useSignIn();
  const guest = me.status === "ready" && !me.user && me.signup === "open" && me.google;
  return (
    <header className={styles.top}>
      <Link href={homeHref(me)} aria-label="PanelSummary, home" className={styles.home}>
        <Mark size={36} />
      </Link>
      {children}
      {guest ? <IconButton label={SIGN_IN.railButton} icon={<PersonIcon size={20} />} className={styles.signIn} onClick={(e) => signIn.open(e.currentTarget)} /> : null}
      {me.status === "ready" ? null : <span aria-hidden="true" className={styles.signInRoom} />}
    </header>
  );
}
