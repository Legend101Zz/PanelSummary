"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Features } from "@/lib/features";
import { fetchAhead } from "@/lib/fetchAhead";
import { useMe, useSignedIn } from "@/lib/me";
import { APP_VERSION } from "@/lib/version";
import { PRIVACY_LINK, SIGN_IN, railGuest } from "@/lib/words";
import { useSignIn } from "@/components/account/SignInProvider";
import { Button, FeedIcon, Mark, PersonIcon, PlusIcon, SettingsIcon, ShelfIcon, TextLink, Wordmark } from "@/components/ui";
import type { NavId } from "./nav";
import { currentNav, homeHref, makeSlot, railItems } from "./nav";
import styles from "./shell.module.css";

const ICONS: Record<NavId, typeof ShelfIcon> = { feed: FeedIcon, shelf: ShelfIcon, make: PlusIcon, settings: SettingsIcon };

/**
 * The desktop left rail (821 px and up): the logo, the pages, the plain "Make your own manga" button (for the person who
 * can make, and for a guest who could after signing in: makeSlot), and a quiet foot.
 * The foot holds the version with the Privacy link beside it (for everyone, so it does not wait for the answer) and, when accounts
 * are on, who is signed in (initial, name, handle) or, for a guest where anyone may sign in, one sentence and the Sign in button.
 * While we do not know who this is (loading, or the server did not answer) and where sign-in is not open or not set up, it shows
 * nothing about people. While we do not know who this is it holds an empty room
 * (aria-hidden, no control) that the stylesheet sizes for the remembered view, so the foot does not jump when the answer comes.
 */
export function SideRail({ features }: { features: Features }) {
  const pathname = usePathname();
  const cur = currentNav(pathname);
  const me = useMe();
  const signIn = useSignIn();
  const user = features.accounts && me.status === "ready" ? me.user : null;
  const make = makeSlot(me);
  const signedIn = useSignedIn();
  const guest = features.accounts && me.status === "ready" && !me.user && me.signup === "open" && me.google;
  return (
    <aside className={styles.rail}>
      <Link href={homeHref(me)} prefetch={fetchAhead(homeHref(me))} className={styles.home} aria-label="PanelSummary, home">
        <Mark size={32} />
        {/* Frame value is 15 px, but with the real Dela Gothic One it measures 180 px wide (PANEL block 76 + gap 3 + SUMMARY 102): 32 + 10 + 180 = 222 px, more than the 205 px inside the rail's padding. 12 px measures about 144 px and fits. */}
        <Wordmark size={12} />
      </Link>
      <nav aria-label="Main" className={styles.navlist}>
        {railItems(features, signedIn).map((item) => {
          const Icon = ICONS[item.id];
          return (
            <Link key={item.id} href={item.href} prefetch={fetchAhead(item.href)} className={styles.nav} aria-current={cur === item.id ? "page" : undefined}>
              <Icon size={20} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      {make === "shown" ? (
        <Button href="/upload" size="lg" variant="secondary" className={styles.sidemake} iconStart={<PlusIcon size={20} />} aria-current={cur === "make" ? "page" : undefined}>
          Make your own manga
        </Button>
      ) : make === "empty" ? (
        <span aria-hidden="true" className={styles.sideSlot} data-slot="make" />
      ) : null}
      <div className={styles.grow} />
      <div className={styles.foot}>
        {user ? (
          <div className={styles.account}>
            <div aria-hidden="true" className={styles.avatar}>
              {(Array.from(user.name.trim())[0] ?? Array.from(user.handle)[0] ?? "?").toUpperCase()}
            </div>
            <div className={styles.who}>
              <div className={styles.name}>{user.name}</div>
              <div className={styles.handle}>@{user.handle}</div>
            </div>
          </div>
        ) : null}
        {guest ? (
          <div className={styles.guest}>
            <p className={styles.guestLine}>{railGuest(me.making)}</p>
            <Button fullWidth iconStart={<PersonIcon size={20} />} onClick={(e) => signIn.open(e.currentTarget)}>
              {SIGN_IN.railButton}
            </Button>
          </div>
        ) : null}
        {features.accounts && me.status !== "ready" ? <div aria-hidden="true" className={styles.footRoom} data-reserve="foot" /> : null}
        <div className={styles.footLine}>
          <p className={styles.version}>PanelSummary {APP_VERSION}</p>
          <TextLink href="/privacy" kind="secondary" aria-current={pathname === "/privacy" ? "page" : undefined}>
            {PRIVACY_LINK}
          </TextLink>
        </div>
      </div>
    </aside>
  );
}
