/** The score model and every market read from it. Ported from backend/oddsforge/{model,markets}. */

export type Matrix = { n: number; m: Float64Array };
export type Sides = { home: number; draw: number; away: number };

export const clip = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
export const sum = (xs: ArrayLike<number>) => {
  let t = 0;
  for (let i = 0; i < xs.length; i++) t += xs[i];
  return t;
};
export const mean = (xs: ArrayLike<number>) => sum(xs) / xs.length;

/** Python's round(): exact ties go to the even digit, toFixed sends them up. */
export function round(x: number, d = 0): number {
  const scaled = Math.abs(x) * 10 ** d;
  if (Math.abs((scaled % 1) - 0.5) < 1e-6) {
    const digits = Math.abs(x).toFixed(Math.min(100, d + 60));
    const cut = digits.indexOf(".") + 1 + d;
    if (/^50*$/.test(digits.slice(cut))) {
      const down = Math.floor(scaled);
      return ((down % 2 === 0 ? down : down + 1) / 10 ** d) * Math.sign(x);
    }
  }
  return Number(x.toFixed(d));
}

/** scipy.optimize.brentq, step for step, so both sides stop at the same point. */
export function brentq(f: (x: number) => number, a: number, b: number, xtol = 2e-12, rtol = 8.881784197001252e-16): number {
  let [pre, cur, blk] = [a, b, 0];
  let [fpre, fcur, fblk] = [f(a), f(b), 0];
  let [spre, scur] = [0, 0];
  if (fpre === 0) return pre;
  if (fcur === 0) return cur;
  if (fpre < 0 === fcur < 0) throw new Error("no root between the two ends");
  for (let i = 0; i < 100; i++) {
    if (fpre !== 0 && fcur !== 0 && fpre < 0 !== fcur < 0) {
      blk = pre;
      fblk = fpre;
      spre = scur = cur - pre;
    }
    if (Math.abs(fblk) < Math.abs(fcur)) {
      [pre, cur, blk] = [cur, blk, cur];
      [fpre, fcur, fblk] = [fcur, fblk, fcur];
    }
    const delta = (xtol + rtol * Math.abs(cur)) / 2;
    const half = (blk - cur) / 2;
    if (fcur === 0 || Math.abs(half) < delta) return cur;
    if (Math.abs(spre) > delta && Math.abs(fcur) < Math.abs(fpre)) {
      let step: number;
      if (pre === blk) step = (-fcur * (cur - pre)) / (fcur - fpre);
      else {
        const dpre = (fpre - fcur) / (pre - cur);
        const dblk = (fblk - fcur) / (blk - cur);
        step = (-fcur * (fblk * dblk - fpre * dpre)) / (dblk * dpre * (fblk - fpre));
      }
      if (2 * Math.abs(step) < Math.min(Math.abs(spre), 3 * Math.abs(half) - delta)) [spre, scur] = [scur, step];
      else [spre, scur] = [half, half];
    } else [spre, scur] = [half, half];
    [pre, fpre] = [cur, fcur];
    cur += Math.abs(scur) > delta ? scur : half > 0 ? delta : -delta;
    fcur = f(cur);
  }
  throw new Error("no convergence");
}

/** scipy.optimize.minimize(method="Nelder-Mead") in two dimensions, with the tolerances the API uses. */
function nelderMead(f: (x: number[]) => number, start: number[]): number[] {
  const at = (x: number[]) => ({ x, y: f(x) });
  let s = [start, [start[0] * 1.05, start[1]], [start[0], start[1] * 1.05]].map(at).sort((a, b) => a.y - b.y);
  for (let i = 1; i < 400; i++) {
    const [best, mid, worst] = s;
    const far = Math.max(...[mid, worst].flatMap((p) => p.x.map((v, k) => Math.abs(v - best.x[k]))));
    if (far <= 1e-6 && Math.max(mid.y - best.y, worst.y - best.y) <= 1e-12) break;
    const centre = best.x.map((v, k) => (v + mid.x[k]) / 2);
    const along = (t: number) => at(centre.map((c, k) => c + t * (c - worst.x[k])));
    const mirror = along(1);
    let next: typeof best | null = mirror;
    if (mirror.y < best.y) {
      const further = along(2);
      if (further.y < mirror.y) next = further;
    } else if (mirror.y >= mid.y) {
      const inside = mirror.y < worst.y ? along(0.5) : along(-0.5);
      next = (mirror.y < worst.y ? inside.y <= mirror.y : inside.y < worst.y) ? inside : null;
    }
    s = next ? [best, mid, next] : [best, ...[mid, worst].map((p) => at(p.x.map((v, k) => best.x[k] + 0.5 * (v - best.x[k]))))];
    s.sort((a, b) => a.y - b.y);
  }
  return s[0].x;
}

// ---------------------------------------------------------------- score matrix

const GOALS = 11;
function poisson(rate: number): Float64Array {
  const p = new Float64Array(GOALS);
  let fact = 1;
  for (let k = 0; k < GOALS; k++) {
    if (k) fact *= k;
    p[k] = (Math.exp(-rate) * rate ** k) / fact;
  }
  p[GOALS - 1] += 1 - sum(p);
  return p;
}

/** P(home = i, away = j), Dixon-Coles corrected, tail mass in the last row and column. */
export function scoreMatrix(lh: number, la: number, rho = 0): Matrix {
  const [ph, pa] = [poisson(lh), poisson(la)];
  const m = new Float64Array(GOALS * GOALS);
  for (let i = 0; i < GOALS; i++) for (let j = 0; j < GOALS; j++) m[i * GOALS + j] = ph[i] * pa[j];
  m[0] *= 1 - lh * la * rho;
  m[1] *= 1 + lh * rho;
  m[GOALS] *= 1 + la * rho;
  m[GOALS + 1] *= 1 - rho;
  let total = 0;
  for (let k = 0; k < m.length; k++) {
    if (m[k] < 0) m[k] = 0;
    total += m[k];
  }
  for (let k = 0; k < m.length; k++) m[k] /= total;
  return { n: GOALS, m };
}

export function outcome({ n, m }: Matrix): Sides {
  const p = { home: 0, draw: 0, away: 0 };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) p[i > j ? "home" : i === j ? "draw" : "away"] += m[i * n + j];
  return p;
}

/** Expected goals implied by a no-vig 1X2 price: Newton on two equations with two unknowns. */
export function impliedRates(pHome: number, pAway: number, rho: number): [number, number] {
  const err = (x: number[]) => {
    const p = outcome(scoreMatrix(Math.exp(clip(x[0], -5, 2.2)), Math.exp(clip(x[1], -5, 2.2)), rho));
    return [p.home - pHome, p.away - pAway];
  };
  let x = [Math.log(2.8 * 0.55), Math.log(2.8 * 0.45)];
  for (let i = 0; i < 12; i++) {
    const e = err(x);
    if (Math.max(Math.abs(e[0]), Math.abs(e[1])) < 1e-9) return [Math.exp(x[0]), Math.exp(x[1])];
    const [u, v] = [err([x[0] + 1e-5, x[1]]), err([x[0], x[1] + 1e-5])];
    const [a, b, c, d] = [(u[0] - e[0]) / 1e-5, (v[0] - e[0]) / 1e-5, (u[1] - e[1]) / 1e-5, (v[1] - e[1]) / 1e-5];
    const det = a * d - b * c;
    x = [x[0] - clip((d * e[0] - b * e[1]) / det, -0.5, 0.5), x[1] - clip((a * e[1] - c * e[0]) / det, -0.5, 0.5)];
  }
  // a few long prices no pair of rates can reproduce exactly: closest fit
  const v = nelderMead((x) => err(x).reduce((t, e) => t + e * e, 0), [Math.log(2.8 * 0.55), Math.log(2.8 * 0.45)]);
  return [Math.exp(clip(v[0], -5, 2.2)), Math.exp(clip(v[1], -5, 2.2))];
}

// ---------------------------------------------------------------- settlement

export type Result = "won" | "half_won" | "void" | "half_lost" | "lost";
export type Settled = { result: Result; factor: number };
type Breakdown = Record<Result, number>;

const split = (line: number) => {
  const q = round(line * 4);
  return q % 2 === 0 ? [line, line] : [(q - 1) / 4, (q + 1) / 4];
};
const half = (x: number) => (x > 1e-9 ? 1 : x < -1e-9 ? -1 : 0);

function combine(a: number, b: number, price: number): Settled {
  const pay = (r: number) => (r === 1 ? price : r === 0 ? 1 : 0);
  const s = a + b;
  const result: Result = s === 2 ? "won" : s === 1 ? "half_won" : s === 0 ? "void" : s === -1 ? "half_lost" : "lost";
  return { result, factor: (pay(a) + pay(b)) / 2 };
}

export function settleAsian(diff: number, side: string, line: number, price: number): Settled {
  const [a, b] = split(line);
  const s = side === "home" ? 1 : -1;
  return combine(half(s * (diff + a)), half(s * (diff + b)), price);
}
export function settleTotal(goals: number, side: string, line: number, price: number): Settled {
  const [a, b] = split(line);
  const s = side === "over" ? 1 : -1;
  return combine(half(s * (goals - a)), half(s * (goals - b)), price);
}
export function settleLeg(market: string, side: string, line: number | null, price: number, hg: number, ag: number): Settled {
  if (market === "ah") return settleAsian(hg - ag, side, line!, price);
  if (market === "ou") return settleTotal(hg + ag, side, line!, price);
  const actual = hg > ag ? "home" : ag > hg ? "away" : "draw";
  return side === actual ? { result: "won", factor: price } : { result: "lost", factor: 0 };
}

export function breakdown({ n, m }: Matrix, market: string, side: string, line: number): Breakdown {
  const out: Breakdown = { won: 0, half_won: 0, void: 0, half_lost: 0, lost: 0 };
  const by = new Float64Array(2 * n - 1);
  const asian = market === "ah";
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) by[asian ? i - j + n - 1 : i + j] += m[i * n + j];
  for (let k = 0; k < by.length; k++)
    out[(asian ? settleAsian(k - n + 1, side, line, 2) : settleTotal(k, side, line, 2)).result] += by[k];
  return out;
}
export const evOf = (b: Breakdown, price: number) =>
  b.won * price + (b.half_won * (price + 1)) / 2 + b.void + b.half_lost * 0.5 - 1;
export function fairPrice(b: Breakdown): number {
  const a = b.won + b.half_won / 2;
  return a <= 0 ? Infinity : (1 - (b.half_won / 2 + b.void + b.half_lost * 0.5)) / a;
}
export const effectiveProb = (b: Breakdown) => 1 / fairPrice(b);

/** Expected return and win probability of one selection. */
export function value(mat: Matrix, p: Sides, market: string, side: string, line: number | null, price: number) {
  if (market === "1x2") return { prob: p[side as keyof Sides], ev: p[side as keyof Sides] * price - 1 };
  const b = breakdown(mat, market, side, line!);
  return { prob: effectiveProb(b), ev: evOf(b, price) };
}

// ---------------------------------------------------------------- all markets of one matrix

const AH_LINES = Array.from({ length: 21 }, (_, i) => (i - 10) / 4);
const TOTAL_LINES = [1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5, 4.5];

export type Ladder = ReturnType<typeof ladder>;
export function ladder(mat: Matrix) {
  const { n, m } = mat;
  let [xh, xa, yes, h1, h2, a1, a2] = [0, 0, 0, 0, 0, 0, 0];
  const cells: { p: number; i: number; j: number }[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const p = m[i * n + j];
      xh += i * p;
      xa += j * p;
      if (i && j) yes += p;
      if (i) h1 += p;
      if (i > 1) h2 += p;
      if (j) a1 += p;
      if (j > 1) a2 += p;
      if (i < 6 && j < 6) cells.push({ p, i, j });
    }
  cells.sort((a, b) => b.p - a.p || b.i - a.i || b.j - a.j);
  const x = outcome(mat);
  const two = (market: string, a: string, b: string) => (line: number) => {
    const [ba, bb] = [breakdown(mat, market, a, line), breakdown(mat, market, b, line)];
    return { fa: fairPrice(ba), fb: fairPrice(bb), pa: effectiveProb(ba), pb: effectiveProb(bb) };
  };
  const [ah, ou] = [two("ah", "home", "away"), two("ou", "over", "under")];
  return {
    xg_home: xh,
    xg_away: xa,
    xg_total: xh + xa,
    xg_diff: xh - xa,
    "1x2": x,
    double_chance: { "1X": x.home + x.draw, "12": x.home + x.away, X2: x.draw + x.away },
    dnb: { home: x.home / (x.home + x.away), away: x.away / (x.home + x.away) },
    btts: { yes, no: 1 - yes },
    team_totals: { home_over_0_5: h1, home_over_1_5: h2, away_over_0_5: a1, away_over_1_5: a2 },
    asian_handicap: AH_LINES.map((line) => {
      const r = ah(line);
      return { line, home_fair: r.fa, away_fair: r.fb, home_prob: r.pa, away_prob: r.pb };
    }),
    totals: TOTAL_LINES.map((line) => {
      const r = ou(line);
      return { line, over_fair: r.fa, under_fair: r.fb, over_prob: r.pa, under_prob: r.pb };
    }),
    top_scores: cells.slice(0, 8).map((c) => ({ score: `${c.i}-${c.j}`, prob: c.p })),
    matrix: Array.from({ length: 7 }, (_, i) => Array.from({ length: 7 }, (_, j) => round(m[i * n + j], 5))),
  };
}

// ---------------------------------------------------------------- prices

export const overround = (prices: number[]) => sum(prices.map((p) => 1 / p)) - 1;

/** Power method: the margin sits mostly on longshots. */
export function devig(prices: number[]): number[] {
  const q = prices.map((p) => 1 / p);
  if (Math.abs(sum(q) - 1) < 1e-12) return q;
  const k = brentq((k) => sum(q.map((x) => x ** k)) - 1, 0.2, 5);
  return q.map((x) => x ** k);
}
export function kelly(prob: number, price: number, fraction = 0.25, cap = 0.05): number {
  const b = price - 1;
  return b <= 0 ? 0 : Math.max(0, Math.min(cap, ((b * prob - (1 - prob)) / b) * fraction));
}

/** Weighted average in log goals; `w` is the share of the first pair. */
export const pool = (lh: number, la: number, mh: number, ma: number, w: number): [number, number] => [
  Math.exp(w * Math.log(lh) + (1 - w) * Math.log(mh)),
  Math.exp(w * Math.log(la) + (1 - w) * Math.log(ma)),
];
export function calibrate(c: { a: number; b: number; h: number }, lh: number, la: number): [number, number] {
  const level = (Math.log(lh) + Math.log(la)) / 2 + c.a;
  const gap = c.b * (Math.log(lh) - Math.log(la)) + c.h;
  return [Math.exp(level + gap / 2), Math.exp(level - gap / 2)];
}
