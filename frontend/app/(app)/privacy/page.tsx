import type { Metadata } from "next";
import { PrivacyScreen } from "@/components/privacy/PrivacyScreen";

export const metadata: Metadata = { title: "Privacy" };

export default function Page() {
  return <PrivacyScreen />;
}
