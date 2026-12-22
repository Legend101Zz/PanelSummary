import { ScreenSkeleton } from "@/components/shell/ScreenSkeleton";

/**
 * Route loading for every screen of the app frame that has no loading view of its own: Add a book, Settings, the landing.
 * It is neutral: no page title, no link and no button (it must be right for any of them), and it imports nothing of the
 * shelf. The shelf (./(shelf)/loading.tsx) and the book page (./books/[id]/loading.tsx) have their own.
 */
export default function Loading() {
  return <ScreenSkeleton />;
}
