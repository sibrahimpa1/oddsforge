"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { money, plainPath, SOURCE } from "@/lib/api";
import Icon, { IconName } from "./Icon";
import { useApp } from "./Providers";

const PLACES: [string, string, IconName, string[]][] = [
  ["/", "Matches", "matches", ["/match"]],
  ["/replay", "Replay", "replay", []],
  ["/bets", "Bets", "bets", ["/leaderboard", "/responsible"]],
  ["/staking", "Staking", "staking", []],
  ["/model", "Model", "model", []],
  ["/ratings", "Teams", "teams", []],
];

export function Brand() {
  return (
    <Link href="/" className="brand">
      <span className="mark">
        <Icon name="zap" size={20} />
      </span>
      OddsForge
    </Link>
  );
}

/** The player's fake credits, or the way to get some. */
export function Bankroll({ small = false }: { small?: boolean }) {
  const { me, ready, withPlayer } = useApp();
  if (!ready) return null;
  if (!me)
    return (
      <button className={`btn go ${small ? "sm" : "w-full"}`} onClick={() => withPlayer(() => {})}>
        {small ? "Get credits" : "Get 1,000 credits"}
      </button>
    );
  if (small)
    return (
      <Link href="/bets" className="badge accent h-8! text-[13px]!">
        <Icon name="wallet" size={15} />
        {money(me.bankroll)}
      </Link>
    );
  const share = Math.min(me.lost_last_24h / Math.max(me.daily_loss_limit, 1e-9), 1);
  return (
    <Link href="/bets" className="well block transition-colors hover:border-line2">
      <span className="flex justify-between gap-2 text-[12px] text-muted">
        <span className="truncate">{me.name}</span>
        <span>fake credits</span>
      </span>
      <span className="mt-0.5 block text-[22px] font-semibold tracking-tight">{money(me.bankroll)}</span>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-lift" aria-hidden>
        <i className="block h-full rounded-full bg-home" style={{ width: `${share * 100}%` }} />
      </span>
      <span className="mt-1.5 block text-[12px] text-muted">
        {money(me.lost_last_24h)} of {money(me.daily_loss_limit)} lost today
      </span>
    </Link>
  );
}

export default function Side() {
  const path = plainPath(usePathname());
  const { me } = useApp();
  const open = (me?.live.open ?? 0) + (me?.replay.open ?? 0);
  return (
    <div className="side">
      <Brand />
      <nav className="nav" aria-label="Main">
        {PLACES.map(([href, label, icon, also]) => (
          <Link key={href} href={href} aria-current={path === href || also.some((a) => path.startsWith(a)) ? "page" : undefined}>
            <span className="ico">
              <Icon name={icon} />
            </span>
            {label}
            {href === "/bets" && open > 0 && (
              <span className="count" title="Open bets">
                {open}
              </span>
            )}
          </Link>
        ))}
      </nav>
      <div className="side-foot">
        <Bankroll />
        <a className="px-2 text-[12px] text-muted underline underline-offset-3 hover:text-ink" href={SOURCE}>
          Demo data
        </a>
      </div>
    </div>
  );
}
