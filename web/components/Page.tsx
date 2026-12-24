"use client";

import Link from "next/link";
import { DEMO, SOURCE } from "@/lib/api";
import ResetDemo from "./ResetDemo";
import { Bankroll, Brand } from "./Side";

/** Title, one line, actions, and the page under them. */
export default function Page({
  title,
  sub,
  actions,
  hideTitle = false,
  children,
}: {
  title: string;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  hideTitle?: boolean;
  children: React.ReactNode;
}) {
  return (
    <main id="main" className="main">
      <div className="phone-top">
        <Brand />
        <Bankroll small />
      </div>
      {hideTitle ? (
        <h1 className="sr-only">{title}</h1>
      ) : (
        <header className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <div className="min-w-[200px] flex-1">
            <h1>{title}</h1>
            {sub && <p className="mt-0.5 text-muted">{sub}</p>}
          </div>
          {actions && <div className="flex max-w-full flex-wrap items-center gap-3">{actions}</div>}
        </header>
      )}
      {children}
      <footer className="page-foot">
        <span>Fake credits only</span>
        <Link className="link" href="/responsible">
          Limits and help
        </Link>
        <a className="link" href={SOURCE}>
          Source on GitHub
        </a>
        {DEMO && <ResetDemo />}
      </footer>
    </main>
  );
}
