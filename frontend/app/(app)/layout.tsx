// The app frame: shelf, Add a book, the book page, the landing, first run, Settings.
// The reader and the PDF viewer are in the (reader) group and never get .app-root.
import { AppShell } from "@/components/shell/AppShell";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  // The screens own their <main id="main"> and their paddings.
  return <AppShell>{children}</AppShell>;
}
