import type { Metadata } from "next";
import { Suspense } from "react";
import MatchByQuery from "@/components/MatchByQuery";

export const metadata: Metadata = { title: "Match" };

export default function Page() {
  return (
    <Suspense>
      <MatchByQuery />
    </Suspense>
  );
}
