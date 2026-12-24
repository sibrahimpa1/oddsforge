/** Skill or luck: the exact spread of what the settled bets could have made. Ported from betting/luck.py. */

import { round, sum } from "./maths.ts";

const CELLS = 60_000;
const BARS = 25;
const [CONFIDENCE, POWER] = [1.6449, 0.8416];

type Settled = {
  stake: number;
  status: string;
  payout: number;
  model_ev: number | null;
  legs: { odds: number; result: string | null; market_prob?: number | null }[];
};

/** Chance of every total payout, and the cents in one step. A payout between two steps is shared by both. */
function spread(pays: [number, number][]): [Float64Array, number] {
  const total = sum(pays.map((x) => x[0]));
  const step = Math.max(1, Math.ceil(total / CELLS));
  const out = new Float64Array(Math.floor(total / step) + pays.length + 2);
  out[0] = 1;
  let top = 0; // everything above is still zero
  for (const [cents, p] of pays) {
    const k = Math.floor(cents / step);
    const part = (cents % step) / step;
    top = Math.min(top + k + 1, out.length - 1);
    for (let i = top; i >= 0; i--) {
      const won = (i >= k ? out[i - k] * (1 - part) : 0) + (i > k ? out[i - k - 1] * part : 0);
      out[i] = out[i] * (1 - p) + won * p;
    }
  }
  return [out, step];
}

export function luck(bets: Settled[]) {
  const pays: [number, number][] = [];
  let [staked, got, skipped, model, market, variance] = [0, 0, 0, 0, 0, 0];
  for (const b of bets.filter((x) => x.status !== "open")) {
    const legs = b.legs.filter((l) => l.result !== "void"); // a refunded leg decides nothing
    if (!legs.length) continue;
    if (legs.some((l) => l.market_prob == null)) {
      skipped++; // placed before the market's chance was kept
      continue;
    }
    const p = legs.reduce((a, l) => a * l.market_prob!, 1);
    const win = round(b.stake * legs.reduce((a, l) => a * l.odds, 1), 2);
    pays.push([Math.round(win * 100), p]);
    staked += Math.round(b.stake * 100);
    got += Math.round(b.payout * 100);
    market += win * p - b.stake;
    model += b.model_ev !== null ? b.stake * b.model_ev : win * p - b.stake;
    variance += win ** 2 * p * (1 - p);
  }
  const n = pays.length;
  if (!n) return { bets: 0, skipped };

  const [dist, step] = spread(pays);
  const at = (q: number) => {
    let [i, c] = [0, dist[0]];
    while (c < q && i < dist.length - 1) c += dist[++i];
    return i;
  };
  const profit = (i: number) => (i * step - staked) / 100;
  const chance = (from: number, to = dist.length) => sum([...dist.subarray(from, to)]);
  const here = Math.floor(got / step);
  const [lo, hi] = [Math.min(at(0.005), here), Math.max(at(0.995), here)];
  const width = Math.ceil((hi - lo + 1) / BARS);
  const ahead = model - market; // what the model claims to know better than the market
  const bars = [];
  for (let i = lo; i <= hi; i += width) bars.push({ from: profit(i), to: profit(i + width), p: chance(i, i + width) });
  return {
    bets: n,
    skipped,
    profit: (got - staked) / 100,
    expected: market,
    low: profit(at(0.05)),
    high: profit(at(0.95)),
    as_good: chance(here),
    bars,
    model_expected: model,
    needed: ahead > 0.005 * n ? Math.ceil(((CONFIDENCE + POWER) / ahead) ** 2 * variance * n) : null,
  };
}
