import type { Metadata } from "next";
import View from "@/components/views/Bets";

export const metadata: Metadata = { title: "My bets" };

export default function Page() {
  return <View />;
}
