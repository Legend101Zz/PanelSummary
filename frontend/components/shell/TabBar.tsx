"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Features } from "@/lib/features";
import { fetchAhead } from "@/lib/fetchAhead";
import { useMe } from "@/lib/me";
import { FeedIcon, PersonIcon, PlusIcon, ShelfIcon } from "@/components/ui";
import type { NavId } from "./nav";
import { currentNav, makeSlot, tabItems } from "./nav";
import styles from "./shell.module.css";

const ICONS: Partial<Record<NavId, typeof ShelfIcon>> = { feed: FeedIcon, shelf: ShelfIcon, settings: PersonIcon };

/**
 * The phone bottom tab bar (820 px and below): fixed at the bottom, one column per tab.
 * "Make" is the raised round button. It is named "Make your own manga" for a screen reader. The person who can
 * make has it, and a guest who could after signing in (makeSlot). While we do not know who this is, and for a guest who is not offered it,
 * its place is an empty slot that the stylesheet sizes (a column or none); the slot holds
 * no control and no word, and the columns follow the number of tabs (grid-auto-flow), so nothing is counted here.
 */
export function TabBar({ features }: { features: Features }) {
  const cur = currentNav(usePathname());
  const me = useMe();
  const tabs = tabItems(features, makeSlot(me), me.status === "ready" && me.canMake);
  return (
    <nav aria-label="Tabs" className={styles.tabbar}>
      {tabs.map((item) => {
        if (item.empty) return <span key={item.id} aria-hidden="true" className={styles.makeSlot} data-slot="make" />;
        const current = cur === item.id ? "page" : undefined;
        if (item.id === "make") {
          return (
            <Link key={item.id} href={item.href} prefetch={fetchAhead(item.href)} className={styles.tabmake} aria-label="Make your own manga" aria-current={current}>
              <span className={styles.circle}>
                <PlusIcon size={26} strokeWidth={3} />
              </span>
              <span>{item.label}</span>
            </Link>
          );
        }
        const Icon = ICONS[item.id] ?? ShelfIcon;
        return (
          <Link key={item.id} href={item.href} prefetch={fetchAhead(item.href)} className={styles.tab} aria-current={current}>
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
