import type { Metadata } from "next";
import { shelfLabel } from "@/lib/words";
import { ShelfScreen } from "@/components/shelf/ShelfScreen";

// the server cannot know who is looking: the neutral word
export const metadata: Metadata = { title: shelfLabel(false) };

export default function Page() {
  return <ShelfScreen />;
}
