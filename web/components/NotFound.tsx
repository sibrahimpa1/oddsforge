"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { matchHref } from "@/lib/api";
import Board from "./Board";

/** Unknown addresses of the static build. /match/10508, the address on a server, goes to its match. */
export default function NotFound() {
  const id = usePathname().match(/\/match\/(\d+)\/?$/)?.[1];
  const router = useRouter();
  useEffect(() => {
    if (id) router.replace(matchHref(Number(id)));
  }, [id, router]);
  return (
    <>
      <Board title="Page not found" left={{ name: "Home", value: "–" }} right={{ name: "Away", value: "–" }}>
        {id ? "Opening the match" : "Page not found"}
      </Board>
      <main id="main" className="wrap pt-6">
        {!id && (
          <Link className="link" href="/">
            See upcoming matches
          </Link>
        )}
      </main>
    </>
  );
}
