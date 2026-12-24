import type { Metadata } from "next";
import { Suspense } from "react";
import { FeedScreen } from "@/components/feed/FeedScreen";
import { FeedLoading } from "@/components/feed/FeedSkeleton";
import { IntroGate } from "@/components/intro/IntroGate";

export const metadata: Metadata = { title: "Feed" };

export default function Page() {
  return (
    <Suspense fallback={<FeedLoading />}>
      <FeedScreen />
      <IntroGate />
    </Suspense>
  );
}
