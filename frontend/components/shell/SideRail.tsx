"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Features } from "@/lib/features";
import { APP_VERSION } from "@/lib/version";
import { Button, FeedIcon, Mark, PlusIcon, SettingsIcon, ShelfIcon, Wordmark } from "@/components/ui";
import type { NavId } from "./nav";
import { currentNav, railItems } from "./nav";
import styles from "./shell.module.css";

export interface RailAccount {
  name: string;
  handle: string;
}

const ICONS: Record<NavId, typeof ShelfIcon> = { feed: FeedIcon, shelf: ShelfIcon, make: PlusIcon, settings: SettingsIcon };

/**
 * The desktop left rail (821 px and up): the logo, the pages, the plain "Make your own manga" button, and a quiet foot.
 * The foot holds the version, and (only when accounts are on) the avatar and handle.
 */
export function SideRail({ features, account }: { features: Features; account?: RailAccount }) {
  const cur = currentNav(usePathname());
  return (
    <aside className={styles.rail}>
      <Link href="/" className={styles.home} aria-label="PanelSummary, home">
        <Mark size={32} />
        {/* Frame value is 15 px, but with the real Dela Gothic One it measures 180 px wide (PANEL block 76 + gap 3 + SUMMARY 102): 32 + 10 + 180 = 222 px, more than the 205 px inside the rail's padding. 12 px measures about 144 px and fits. */}
        <Wordmark size={12} />
      </Link>
      <nav aria-label="Main" className={styles.navlist}>
        {railItems(features).map((item) => {
          const Icon = ICONS[item.id];
          return (
            <Link key={item.id} href={item.href} className={styles.nav} aria-current={cur === item.id ? "page" : undefined}>
              <Icon size={20} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <Button href="/upload" size="lg" variant="secondary" className={styles.sidemake} iconStart={<PlusIcon size={20} />} aria-current={cur === "make" ? "page" : undefined}>
        Make your own manga
      </Button>
      <div className={styles.grow} />
      <div className={styles.foot}>
        {features.accounts && account ? (
          <div className={styles.account}>
            <div aria-hidden="true" className={styles.avatar}>
              {account.name.slice(0, 1).toUpperCase()}
            </div>
            <div className={styles.who}>
              <div className={styles.name}>{account.name}</div>
              <div className={styles.handle}>{account.handle}</div>
            </div>
          </div>
        ) : null}
        <p className={styles.version}>PanelSummary {APP_VERSION}</p>
      </div>
    </aside>
  );
}
