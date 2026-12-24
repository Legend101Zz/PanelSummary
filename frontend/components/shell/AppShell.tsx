import type { ReactNode } from "react";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { KeyStayedNotice } from "@/components/account/KeyStayedNotice";
import { SignInNotice } from "@/components/account/SignInNotice";
import { SomeoneElseNotice } from "@/components/account/SomeoneElseNotice";
import { SkipLink } from "@/components/ui";
import { SideRail } from "./SideRail";
import { TabBar } from "./TabBar";
import styles from "./shell.module.css";

/**
 * The app frame (design B): the left rail from 821 px up, the bottom tab bar at 820 px and below, and the page in #app-content.
 * Screens own their <main id="main"> and their paddings. The reader is outside this frame.
 */
export function AppShell({ children, features = FEATURES }: { children: ReactNode; features?: Features }) {
  return (
    <div className={`app-root ${styles.root}`}>
      <SkipLink />
      <SideRail features={features} />
      <TabBar features={features} />
      <div id="app-content" className={styles.content}>
        <SignInNotice placement="content" />
        <KeyStayedNotice />
        <SomeoneElseNotice />
        {children}
      </div>
    </div>
  );
}
