"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { delta, money, pct, plainPath, signed } from "@/lib/api";
import Board from "./Board";
import { useApp } from "./Providers";

const TABS = [
  ["/bets", "My bets"],
  ["/leaderboard", "Leaderboard"],
  ["/responsible", "Limits and help"],
] as const;

export default function Account({ title, children }: { title: string; children: React.ReactNode }) {
  const path = plainPath(usePathname());
  const { me } = useApp();
  const profit = me ? me.bankroll - me.starting_bankroll : 0;
  const clv = me?.replay.clv;
  return (
    <>
      <Board
        title={title}
        left={{ name: "Bankroll", value: me ? Math.round(me.bankroll).toLocaleString("en-GB") : "–" }}
        right={{ name: "Profit", value: me ? delta(profit, 0) : "–" }}
      >
        {me && (me.live.settled + me.replay.settled > 0) ? (
          <>
            Return {signed((me.live.profit + me.replay.profit) / Math.max(me.live.staked + me.replay.staked, 1e-9))}
            {clv && clv.n >= 10 && `, ${pct(clv.beat)} of ${clv.n} bets beat the closing line`}
          </>
        ) : (
          `Fake credits${me ? `, ${money(me.stake_limit)} most per bet` : ""}`
        )}
      </Board>
      <main id="main" className="wrap max-w-[1040px] pt-6">
        <nav aria-label="Bets" className="mb-6 flex flex-wrap gap-x-6 gap-y-2">
          {TABS.map(([href, label]) => (
            <Link
              key={href}
              href={href}
              aria-current={path === href ? "page" : undefined}
              className={path === href ? "font-semibold text-lamp" : "link soft"}
            >
              {label}
            </Link>
          ))}
        </nav>
        {children}
      </main>
    </>
  );
}
