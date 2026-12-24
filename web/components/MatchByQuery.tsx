"use client";

import { useSearchParams } from "next/navigation";
import View from "./views/Match";

/** The match page of the static build: /match?id=10508. */
export default function MatchByQuery() {
  const id = useSearchParams().get("id") ?? "";
  return <View key={id} id={/^\d+$/.test(id) ? id : "0"} />;
}
