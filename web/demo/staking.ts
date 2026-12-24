/** What a betting rule did in the holdout, and the spread of what it could do next. Ported from staking.py. */

import { core, file, type LabFile, type League, type PriceFile } from "./data.ts";
import { probabilities, valid } from "./lab.ts";
import { Refused } from "./engine.ts";
import { clip, devig, mean, round, scoreMatrix, settleLeg, sum, value } from "./maths.ts";
import { integers, percentile, type Seed } from "./random.ts";

const PATHS = 2000;
const FRACTIONS = [0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.35, 0.5, 0.75, 1.0];
const RISK = 0.1;
const DRAWS: Seed = [
  [0x6b00d0fb, 0x170ad4f8, 0xa9bbfcf8, 0x8690096e],
  [0x05f8ac07, 0xffe071c3, 0xb0001692, 0x8186734b],
]; // numpy.random.default_rng(11)
const BOOTSTRAP: Seed = [
  [0x1aa1b534, 0x5996452d, 0x09585eb7, 0xa69561e3],
  [0x418ddadb, 0x3af71a82, 0x588133bc, 0x447873a9],
]; // numpy.random.default_rng(0)

export type Rule = {
  league: League;
  model?: string | null;
  market: "1x2" | "ah" | "ou";
  price: "pinnacle" | "avg" | "best";
  min_edge: number;
  max_edge: number;
  staking: "kelly" | "flat";
  size: number;
  cap: number;
  day_cap: number;
  stop: number | null;
  horizon: number;
  dd_limit: number;
  season_from: string | null;
  season_to: string | null;
};
const DEFAULTS: Rule = {
  league: "MLS",
  market: "1x2",
  price: "best",
  min_edge: 0.03,
  max_edge: 0.25,
  staking: "kelly",
  size: 0.25,
  cap: 0.05,
  day_cap: 0.25,
  stop: null,
  horizon: 300,
  dd_limit: 0.2,
  season_from: null,
  season_to: null,
};
const LIMITS = {
  min_edge: [0, 0.25],
  max_edge: [0.01, 1],
  size: [1e-9, 1],
  cap: [1e-9, 0.05],
  day_cap: [1e-9, 1],
  stop: [0.05, 0.95],
  horizon: [30, 1000],
  dd_limit: [0.05, 0.9],
} as const;

type Bet = { season: string; day: string; price: number; ev: number; factor: number; clv: number | null };
const cache = new Map<string, Bet[]>();

/** The best side of every match with a price: one bet per match. */
async function candidates(r: Rule, model: string): Promise<Bet[]> {
  const key = [model, r.market, r.price].join();
  const known = cache.get(key);
  if (known) return known;
  const [f, prices, p, rates] = await Promise.all([
    file<LabFile>(`lab-${r.league}`),
    file<PriceFile>(`prices-${r.league}-${r.market}`),
    probabilities(r.league, model),
    file<[number, number][]>(`lab-${model}`),
  ]);
  const from = (await core()).holdout_from[r.league];
  const three = r.market === "1x2";
  const sides = { "1x2": ["home", "draw", "away"], ah: ["home", "away"], ou: ["over", "under"] }[r.market];
  const out = f.id.flatMap((id, i): Bet[] => {
    const season = f.seasons[f.season[i]];
    const q = prices[r.price][id];
    if (season < from || !q) return [];
    const [line, at] = three ? [null, q] : [q[0], q.slice(1)];
    const c = r.league === "EPL" ? prices.after[id] : undefined;
    const fair = c && (three || c[0] === line) ? devig(three ? c : c.slice(1)) : null;
    const mat = three ? null : scoreMatrix(...rates[i], f.rho[model][f.season[i]]);
    const evs = at.map((price, k) => (three ? p[i][k] * price - 1 : value(mat!, null!, r.market, sides[k], line, price).ev));
    const k = evs.indexOf(Math.max(...evs));
    return [
      {
        season,
        day: f.kickoff[i].slice(0, 10),
        price: at[k],
        ev: evs[k],
        factor: settleLeg(r.market, sides[k], line, at[k], ...f.goals[i]).factor,
        clv: fair && at[k] * fair[k] - 1,
      },
    ];
  });
  cache.set(key, out);
  return out;
}

const kelly = (b: Bet, fraction: number, cap: number) => {
  const p = (1 + b.ev) / b.price; // the win probability with the same expected return, so pushes are handled
  return clip(((p * b.price - 1) / (b.price - 1)) * fraction, 0, cap);
};

/** Return on the start-of-day bankroll per matchday. Stakes over the daily cap are scaled down. */
function dayReturns(bets: Bet[], day: number[], n: number, stakes: number[], cap: number): Float64Array {
  const total = new Float64Array(n);
  const out = new Float64Array(n);
  stakes.forEach((s, i) => (total[day[i]] += s));
  bets.forEach((b, i) => {
    const t = total[day[i]];
    out[day[i]] += stakes[i] * (t > cap ? cap / t : 1) * (b.factor - 1);
  });
  return out;
}

const EPS = 1e-9; // a fall of exactly the limit is not over it, whatever the last bit says

/** One bankroll path from 1. `keep` sees the bankroll after each day; returns the end and the drawdown. */
function path(ret: Float64Array, days: number, day: (i: number) => number, compound: boolean, stop: number | null, keep?: (i: number, bank: number) => void) {
  let [bank, peak, worst, gains, over] = [1, 1, 0, 0, false];
  for (let i = 0; i < days; i++) {
    if (!over) {
      if (compound) bank *= 1 + ret[day(i)];
      else bank = Math.max(1 + (gains += ret[day(i)]), 0);
      if (bank > peak) peak = bank;
      const down = 1 - bank / peak;
      if (down > worst) worst = down;
      if ((stop && bank <= peak * (1 - stop + EPS)) || (!compound && bank <= 0)) over = true;
    }
    keep?.(i, bank);
  }
  return { bank, worst };
}

export async function staking(body: Partial<Rule>, inCharge: string | null) {
  const r = { ...DEFAULTS, ...body };
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const v = r[k as keyof typeof LIMITS];
    if (!(k === "stop" && v === null) && !(typeof v === "number" && v >= lo && v <= hi)) throw new Refused(422, `${k} is out of range`);
  }
  if (r.league === "MLS" && r.market !== "1x2") throw new Refused(422, "MLS has 1X2 prices only");
  if (r.min_edge >= r.max_edge) throw new Refused(422, "the smallest edge must be below the largest");
  const model = r.model || inCharge || (await core()).default_model[r.league];
  await valid(r.league, model);
  const meta = { model, timing: r.league === "EPL" ? "open" : "close" };
  const b = (await candidates(r, model)).filter(
    (x) => x.ev >= r.min_edge && x.ev <= r.max_edge && (!r.season_from || x.season >= r.season_from) && (!r.season_to || x.season <= r.season_to),
  );
  const n = b.length;
  if (n < 30) return { bets: n, enough: false, ...meta };

  const dates = [...new Set(b.map((x) => x.day))];
  const at = new Map(dates.map((d, i) => [d, i]));
  const day = b.map((x) => at.get(x.day)!);
  const compound = r.staking === "kelly";
  const stakes = b.map((x) => (compound ? kelly(x, r.size, r.cap) : Math.min(r.size, r.cap)));
  const ret = dayReturns(b, day, dates.length, stakes, r.day_cap);
  const curve: number[] = [];
  const history = path(ret, dates.length, (i) => i, compound, r.stop, (_, bank) => curve.push(bank));

  const profit = Float64Array.from(b, (x) => x.factor - 1);
  const pick = integers(BOOTSTRAP, n, PATHS * n);
  const rois = new Float64Array(PATHS);
  for (let j = 0, k = 0; j < PATHS; j++) {
    let t = 0;
    for (let i = 0; i < n; i++) t += profit[pick[k++]];
    rois[j] = t / n;
  }
  rois.sort();

  const perDay = n / dates.length;
  const days = clip(round(r.horizon / perDay), 5, 400);
  const idx = integers(DRAWS, dates.length, days * PATHS);
  const bank = new Float64Array(days * PATHS);
  const worst = new Float64Array(PATHS);
  const run = (ret: Float64Array, compound: boolean, stop: number | null, each: (j: number, x: { bank: number; worst: number }) => void, all = false) => {
    for (let j = 0; j < PATHS; j++)
      each(j, path(ret, days, (i) => idx[i * PATHS + j], compound, stop, all ? (i, x) => (bank[i * PATHS + j] = x) : undefined));
  };
  run(ret, compound, r.stop, (j, x) => (worst[j] = x.worst), true);
  const row = (d: number) => bank.slice(d * PATHS, (d + 1) * PATHS).sort();
  const bands = (d: number) => {
    const s = row(d);
    return { p5: percentile(s, 5), p25: percentile(s, 25), p50: percentile(s, 50), p75: percentile(s, 75), p95: percentile(s, 95) };
  };
  const k = Math.min(days, 60);
  const points = [...new Set(Array.from({ length: k }, (_, i) => (i === k - 1 ? days - 1 : Math.floor(i * ((days - 1) / (k - 1))))))];
  const share = (xs: ArrayLike<number>, f: (x: number) => boolean) => Array.from(xs).filter(f).length / xs.length;

  let best = 0;
  const [ends, falls] = [new Float64Array(PATHS), new Float64Array(PATHS)];
  const sizes = FRACTIONS.map((fraction) => {
    run(dayReturns(b, day, dates.length, b.map((x) => kelly(x, fraction, r.cap)), r.day_cap), true, null, (j, x) => {
      ends[j] = x.bank;
      falls[j] = x.worst;
    });
    const risk = share(falls, (x) => x > r.dd_limit + EPS);
    const median = percentile(ends.slice().sort(), 50);
    if (risk <= RISK && median > 1) best = fraction;
    return { fraction, median, risk };
  });

  const final = row(days - 1);
  const drops = worst.slice().sort();
  const clv = b.flatMap((x) => (x.clv === null ? [] : [x.clv]));
  const step = Math.max(1, Math.floor(dates.length / 200));
  let [losing, longest] = [0, 0];
  for (const x of profit) longest = Math.max(longest, (losing = x < 0 ? losing + 1 : 0));
  return {
    enough: true,
    bets: n,
    days: dates.length,
    roi: mean(profit),
    roi_ci95: [percentile(rois, 2.5), percentile(rois, 97.5)],
    model_ev: mean(b.map((x) => x.ev)),
    hit_rate: share(profit, (x) => x > 0),
    avg_price: mean(b.map((x) => x.price)),
    avg_stake: mean(stakes),
    longest_losing_run: longest,
    clv: clv.length ? { mean: mean(clv), beat: share(clv, (x) => x > 0), n: clv.length } : null,
    history: {
      final: history.bank,
      max_drawdown: history.worst,
      stopped: !!r.stop && history.worst >= r.stop - EPS,
      curve: dates.flatMap((t, i) => ((i % step === 0 && i < dates.length - 1) || i === dates.length - 1 ? [{ t, bank: curve[i] }] : [])),
    },
    outlook: {
      horizon: round(days * perDay),
      paths: PATHS,
      fan: [
        { bets: 0, p5: 1, p25: 1, p50: 1, p75: 1, p95: 1 },
        ...points.map((d) => ({ bets: round((d + 1) * perDay), ...bands(d) })),
      ],
      loss: share(final, (x) => x < 1 - EPS),
      median: percentile(final, 50),
      drawdown_median: percentile(drops, 50),
      drawdown_p95: percentile(drops, 95),
      over_limit: share(worst, (x) => x > r.dd_limit + EPS),
      stopped: r.stop ? share(worst, (x) => x >= r.stop! - EPS) : null,
    },
    sizes,
    best_fraction: best,
    dd_limit: r.dd_limit,
    seasons: [...new Set(b.map((x) => x.season))].sort().map((season) => {
      const g = b.filter((x) => x.season === season);
      return { season, bets: g.length, roi: sum(g.map((x) => x.factor - 1)) / g.length };
    }),
    ...meta,
  };
}
