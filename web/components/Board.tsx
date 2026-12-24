"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { money, plainPath, SOURCE } from "@/lib/api";
import { useApp } from "./Providers";

const PLACES = [
  ["/", "Matches", ["/match"]],
  ["/replay", "Replay", []],
  ["/bets", "Bets", ["/leaderboard", "/responsible"]],
  ["/staking", "Staking", []],
  ["/model", "Model", []],
  ["/ratings", "Teams", []],
] as const;

type Side = { name: string; note?: string; value: string };

/** The scoreboard every page opens with: two sides, their numbers, and one line under them. */
export default function Board({ title, left, right, children }: { title: string; left: Side; right: Side; children?: React.ReactNode }) {
  const path = plainPath(usePathname());
  const { me, ready, withPlayer } = useApp();
  return (
    <header className="board">
      <a href="#main" className="sr-only focus:not-sr-only">
        Skip to content
      </a>
      <div className="wrap top">
        <Link href="/" className="brand">
          OddsForge
        </Link>
        <a className="link small" href={SOURCE}>
          Demo data
        </a>
        <div className="ml-auto text-right">
          {me ? (
            <Link href="/bets" className="font-medium">
              {me.name} <b className="font-semibold">{money(me.bankroll)}</b> <span className="max-[760px]:hidden">credits</span>
            </Link>
          ) : (
            ready && (
              <button className="link" onClick={() => withPlayer(() => {})}>
                Get 1,000 fake credits
              </button>
            )
          )}
        </div>
      </div>
      <div className="wrap score">
        <h1 className="sr-only">{title}</h1>
        <div className="side left">
          {left.name}
          {left.note && <small>{left.note}</small>}
        </div>
        <div className="lamps">
          <span className="lamp">{left.value}</span>
          <span className="lamp">{right.value}</span>
        </div>
        <div className="side">
          {right.name}
          {right.note && <small>{right.note}</small>}
        </div>
        <div className="mid">{children}</div>
      </div>
      <nav aria-label="Main" className="bg-night">
        <div className="wrap panels">
          {PLACES.map(([href, label, also]) => {
            const here = path === href || also.some((a) => path.startsWith(a));
            return (
              <Link key={href} href={href} aria-current={here ? "page" : undefined}>
                {label}
              </Link>
            );
          })}
        </div>
      </nav>
    </header>
  );
}
