"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { CSSProperties } from "react";
import type { Features } from "@/lib/features";
import { FeedIcon, PersonIcon, PlusIcon, ShelfIcon } from "@/components/ui";
import type { NavId } from "./nav";
import { currentNav, tabItems } from "./nav";
import styles from "./shell.module.css";

const ICONS: Partial<Record<NavId, typeof ShelfIcon>> = { feed: FeedIcon, shelf: ShelfIcon, settings: PersonIcon };

/**
 * The phone bottom tab bar (820 px and below): fixed at the bottom, one column per tab.
 * "Make" is the raised round button. It is named "Make your own manga" for a screen reader.
 */
export function TabBar({ features }: { features: Features }) {
  const cur = currentNav(usePathname());
  const tabs = tabItems(features);
  return (
    <nav aria-label="Tabs" className={styles.tabbar} style={{ "--tabs": tabs.length } as CSSProperties}>
      {tabs.map((item) => {
        const current = cur === item.id ? "page" : undefined;
        if (item.id === "make") {
          return (
            <Link key={item.id} href={item.href} className={styles.tabmake} aria-label="Make your own manga" aria-current={current}>
              <span className={styles.circle}>
                <PlusIcon size={26} strokeWidth={3} />
              </span>
              <span>{item.label}</span>
            </Link>
          );
        }
        const Icon = ICONS[item.id] ?? ShelfIcon;
        return (
          <Link key={item.id} href={item.href} className={styles.tab} aria-current={current}>
            <span className={styles.ico}>
              <Icon size={22} />
            </span>
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
