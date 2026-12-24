"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { matchHref } from "@/lib/api";
import Page from "./Page";
import { Empty } from "./ui";

/** Unknown addresses of the static build. /match/10508, the address on a server, goes to its match. */
export default function NotFound() {
  const id = usePathname().match(/\/match\/(\d+)\/?$/)?.[1];
  const router = useRouter();
  const [lost, setLost] = useState(false); // the built page is one for all addresses, so it learns its own in the browser
  useEffect(() => {
    if (id) router.replace(matchHref(Number(id)));
    setLost(!id);
  }, [id, router]);
  return (
    <Page title={lost ? "Page not found" : "Opening the page"} hideTitle>
      {lost && (
        <Empty icon="matches" title="Page not found">
          <Link className="btn" href="/">
            See upcoming matches
          </Link>
        </Empty>
      )}
    </Page>
  );
}
