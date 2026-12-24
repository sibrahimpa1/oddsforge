import type { Metadata } from "next";
import View from "@/components/views/Match";

export const metadata: Metadata = { title: "Match" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <View id={(await params).id} />;
}
