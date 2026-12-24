"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { delta, money, pct, plainPath, signed } from "@/lib/api";
import Page from "./Page";
import { useApp } from "./Providers";
import { Kpi } from "./ui";

const TABS = [
  ["/bets", "My bets"],
  ["/leaderboard", "Leaderboard"],
  ["/responsible", "Limits and help"],
] as const;

export default function Account({ title, children }: { title: string; children: React.ReactNode }) {
  const path = plainPath(usePathname());
  const { me } = useApp();
  const profit = me ? me.live.profit + me.replay.profit : 0;
  const clv = me?.replay.clv;
  const settled = me ? me.live.settled + me.replay.settled : 0;
  const won = me ? me.live.won + me.replay.won : 0;
  return (
    <Page
      title={title}
      actions={
        <nav aria-label="Bets" className="seg">
          {TABS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      }
    >
      {me && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Kpi label="Bankroll" value={money(me.bankroll)} />
          <Kpi label="Profit" value={delta(profit)} color={profit < 0 ? "var(--color-bad)" : "var(--color-good)"} />
          <Kpi
            label="Return"
            value={settled ? signed((me.live.profit + me.replay.profit) / Math.max(me.live.staked + me.replay.staked, 1e-9)) : "–"}
            note={settled > 0 && `${won} of ${settled} won`}
            color="var(--color-draw)"
          />
          <Kpi label="Beat the close" value={clv?.n ? pct(clv.beat) : "–"} note={!!clv?.n && `${clv.n} ${clv.n === 1 ? "bet" : "bets"}`} color="var(--color-away)" />
        </div>
      )}
      {children}
    </Page>
  );
}
