import type { Metadata } from "next";
import View from "@/components/views/Model";

export const metadata: Metadata = { title: "Model" };

export default function Page() {
  return <View />;
}
