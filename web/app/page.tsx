import type { Metadata } from "next";
import View from "@/components/views/Matches";

export const metadata: Metadata = { title: "Matches" };

export default function Page() {
  return <View />;
}
