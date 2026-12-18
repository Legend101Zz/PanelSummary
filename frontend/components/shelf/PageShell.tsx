import { AppShell } from "@/components/shell/AppShell";

/**
 * The app frame for pages that render outside the (app) layout: the 404 page and the error page.
 * The same frame as app/(app)/layout.tsx: the rail and the tab bar.
 */
export function PageShell({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
