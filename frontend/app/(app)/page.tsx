import type { Metadata } from "next";
import { ShelfScreen } from "@/components/shelf/ShelfScreen";

export const metadata: Metadata = { title: "My shelf" };

export default function Page() {
  return <ShelfScreen />;
}
