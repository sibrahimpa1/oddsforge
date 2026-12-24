"use client";

import { delta, pct, whole } from "@/lib/api";
import { Chip } from "./ui";

export type Luck = {
  bets: number;
  skipped: number;
  profit?: number;
  expected?: number;
  low?: number;
  high?: number;
  as_good?: number;
  bars?: { from: number; to: number; p: number }[];
  needed?: number | null;
};

const share = (p: number) => (p < 0.01 ? "Under 1%" : p > 0.99 ? "Over 99%" : pct(p));

/** Where the player's result falls among everything the same bets could have made. */
export default function LuckCheck({ luck }: { luck: Luck }) {
  if (luck.bets < 3 || !luck.bars) return null; // two bets have no spread worth drawing
  const { bars, needed, skipped } = luck;
  const [profit, good, low, high] = [luck.profit!, luck.as_good!, luck.low!, luck.high!];
  const you = bars.findLastIndex((b) => b.from <= profit);
  const most = Math.max(...bars.map((b) => b.p));
  const at = ((you + 0.5) / bars.length) * 100;
  const [verdict, tone] = good < 0.05 ? ["Better than luck usually does", "good"] : good > 0.95 ? ["Worse than luck usually does", "bad"] : ["Within ordinary luck", ""];
  return (
    <section className="card">
      <div className="card-head">
        <Chip icon="percent">Skill or luck</Chip>
        <span className={`badge end ${tone}`}>{verdict}</span>
      </div>
      <div className="grid items-end gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid gap-5">
          <div>
            <div className="text-[38px] font-semibold leading-tight tracking-tight">{share(good)}</div>
            <p className="text-muted">chance that luck alone does at least this well</p>
          </div>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
            <dt className="text-muted">You, after {luck.bets} bets</dt>
            <dd className="text-right font-semibold">{delta(profit)}</dd>
            <dt className="text-muted">On average, at the market&apos;s chances</dt>
            <dd className="text-right">{delta(luck.expected!)}</dd>
            <dt className="text-muted">Nine times in ten</dt>
            <dd className="text-right">
              {delta(low)} to {delta(high)}
            </dd>
            {needed != null && (
              <>
                <dt className="text-muted">Bets it takes to prove the model&apos;s edge</dt>
                <dd className="text-right font-semibold text-accent">{needed > 100_000 ? "over 100,000" : whole(needed)}</dd>
              </>
            )}
          </dl>
          {skipped > 0 && <p className="text-[12px] text-muted">{skipped} older {skipped === 1 ? "bet" : "bets"} left out</p>}
        </div>
        <figure
          role="img"
          aria-label={`Possible results of these ${luck.bets} bets, from ${delta(bars[0].from)} to ${delta(bars[bars.length - 1].to)}. Yours is ${delta(profit)}.`}
        >
          <div className="relative h-6 text-[12px] font-semibold text-accent">
            <span className="absolute whitespace-nowrap" style={{ left: `clamp(38px, ${at}%, calc(100% - 38px))`, transform: "translateX(-50%)" }}>
              You {delta(profit)}
            </span>
          </div>
          <div className="flex h-40 items-end gap-[3px]">
            {bars.map((b, i) => (
              <span key={b.from} className="group flex h-full flex-1 items-end" title={`${delta(b.from)} to ${delta(b.to)}: ${pct(b.p, 1)}`}>
                <i
                  className={`block w-full rounded-t-[4px] ${i === you ? "bg-home" : i > you ? "bg-[#9a4a1c]" : "bg-[#38425a]"}`}
                  style={{ height: `max(${(b.p / most) * 100}%, 3px)` }}
                />
              </span>
            ))}
          </div>
          <figcaption className="mt-2 flex justify-between text-[12px] text-muted">
            <span>{delta(bars[0].from, 0)}</span>
            <span>Profit</span>
            <span>{delta(bars[bars.length - 1].to, 0)}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
