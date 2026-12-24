import type { Metadata } from "next";
import { WholeWays } from "@/components/reader/WholeWays";
import { NotFoundScreen } from "@/components/shelf/NotFoundScreen";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      <WholeWays />
      <NotFoundScreen />
    </>
  );
}
