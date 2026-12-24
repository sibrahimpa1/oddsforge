import type { Metadata } from "next";
import View from "@/components/views/Leaderboard";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page() {
  return <View />;
}
