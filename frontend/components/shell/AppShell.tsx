import type { ReactNode } from "react";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { SkipLink } from "@/components/ui";
import { SideRail } from "./SideRail";
import type { RailAccount } from "./SideRail";
import { TabBar } from "./TabBar";
import styles from "./shell.module.css";

/**
 * The app frame (design B): the left rail from 821 px up, the bottom tab bar at 820 px and below, and the page in #app-content.
 * Screens own their <main id="main"> and their paddings. The reader is outside this frame.
 */
export function AppShell({ children, features = FEATURES, account }: { children: ReactNode; features?: Features; account?: RailAccount }) {
  return (
    <div className={`app-root ${styles.root}`}>
      <SkipLink />
      <SideRail features={features} account={account} />
      <TabBar features={features} />
      <div id="app-content" className={styles.content}>
        {children}
      </div>
    </div>
  );
}
