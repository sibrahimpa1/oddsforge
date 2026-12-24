/** Model comparison and promotion gates on the stored walk-forward predictions. Ported from lab.py. */

import { core, file, type LabFile, type League } from "./data.ts";
import { Refused } from "./engine.ts";
import { devig, mean, outcome, scoreMatrix, sum } from "./maths.ts";

const OUTCOMES = ["home", "draw", "away"] as const;
const MIN_SEGMENT = 40;
const GATE_MATCHES = 1000;
const GATE_ECE = 0.005;
const GATE_SEGMENT = 150;
const KM = ["Under 800 km", "800 to 2,000 km", "2,000 to 3,200 km", "Over 3,200 km"];
const MONTHS = "January February March April May June July August September October November December".split(" ");

type P = [number, number, number];
const cache = new Map<string, P[]>();

/** Every stored 1X2 probability of one model, read from its score matrix as in the pipeline. */
export async function probabilities(league: League, model: string): Promise<P[]> {
  let out = cache.get(model);
  if (!out) {
    const [f, rates] = await Promise.all([file<LabFile>(`lab-${league}`), file<[number, number][]>(`lab-${model}`)]);
    out = rates.map(([lh, la], i) => {
      const p = outcome(scoreMatrix(lh, la, f.rho[model][f.season[i]]));
      return [p.home, p.draw, p.away];
    });
    cache.set(model, out);
  }
  return out;
}

type Row = { season: string; y: number; month: string; knockout: boolean; km: number | null; p: Record<string, P> };

async function shared(league: League, ...models: string[]): Promise<Row[]> {
  const f = await file<LabFile>(`lab-${league}`);
  const ps = await Promise.all(models.map((m) => probabilities(league, m)));
  return f.id.flatMap((_, i) => {
    const c = f.close[i];
    if (!c || Math.min(...c) <= 1) return [];
    const [h, a] = f.goals[i];
    const month = Number(f.kickoff[i].slice(5, 7));
    return [
      {
        season: f.seasons[f.season[i]],
        y: h > a ? 0 : h === a ? 1 : 2,
        month: `${String(month).padStart(2, "0")} ${MONTHS[month - 1]}`,
        knockout: !!f.knockout[i],
        km: f.km && f.km[i],
        p: { market: devig(c) as P, ...Object.fromEntries(models.map((m, k) => [m, ps[k][i]])) },
      },
    ];
  });
}

function segment(r: Row, dim: string, model: string): string {
  if (dim === "season") return r.season;
  if (dim === "month") return r.month;
  if (dim === "stage") return r.knockout ? "Knockout" : "Regular season";
  if (dim === "travel") return KM[r.km!];
  const top = Math.max(...r.p[model]);
  return top <= 0.45 ? "Under 45%" : top <= 0.55 ? "45 to 55%" : top <= 0.65 ? "55 to 65%" : "Over 65%";
}

const losses = (rows: Row[], model: string) => rows.map((r) => -Math.log(Math.min(1, Math.max(1e-12, r.p[model][r.y]))));

/** Mean of a - b with a 95% interval. */
export function paired(a: number[], b: number[]) {
  const d = a.map((x, i) => x - b[i]);
  const m = mean(d);
  const half = d.length > 1 ? (1.96 * Math.sqrt(sum(d.map((x) => (x - m) ** 2)) / (d.length - 1))) / Math.sqrt(d.length) : 0;
  return { delta: m, lo: m - half, hi: m + half };
}

function reliability(p: number[], hit: number[], bins: number) {
  const order = p.map((_, i) => i).sort((a, b) => p[a] - p[b] || a - b);
  const out = [];
  let at = 0;
  for (let k = 0; k < bins; k++) {
    const chunk = order.slice(at, (at += Math.floor(p.length / bins) + (k < p.length % bins ? 1 : 0)));
    if (chunk.length) out.push({ pred: mean(chunk.map((i) => p[i])), obs: mean(chunk.map((i) => hit[i])), n: chunk.length });
  }
  return out;
}

function wilson(k: number, n: number) {
  const z = 1.96;
  const p = k / n;
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { lo: (mid - half) / (1 + (z * z) / n), hi: (mid + half) / (1 + (z * z) / n) };
}

function summary(rows: Row[], model: string) {
  const col = (k: number) => rows.map((r) => r.p[model][k]);
  const hit = (k: number) => rows.map((r) => +(r.y === k));
  const three = (f: (k: number) => number) => ({ home: f(0), draw: f(1), away: f(2) });
  return {
    log_loss: mean(losses(rows, model)),
    brier: mean(rows.map((r) => sum(r.p[model].map((p, k) => (p - +(r.y === k)) ** 2)))),
    ece: mean(
      [0, 1, 2].map((k) => sum(reliability(col(k), hit(k), 10).map((r) => r.n * Math.abs(r.pred - r.obs))) / rows.length),
    ),
    accuracy: mean(rows.map((r) => +(r.p[model].indexOf(Math.max(...r.p[model])) === r.y))),
    mean_pred: three((k) => mean(col(k))),
    observed: three((k) => mean(hit(k))),
  };
}

export async function valid(league: League, ...models: string[]) {
  const known = (await core()).models;
  if (!models.every((m) => known.some((x) => x[0] === m && x[1] === league))) throw new Refused(422, "unknown model");
}

const rank = (name: string) => (name.startsWith("Under") ? 0 : name.startsWith("Over") ? 2 : 1);

export async function compare(
  league: League,
  champion: string,
  challenger: string,
  q: { from: string | null; to: string | null; segment: string; only: string | null },
) {
  let rows = await shared(league, champion, challenger);
  const seasons = [...new Set(rows.map((r) => r.season))].sort();
  const [from, to] = [q.from || (await core()).holdout_from[league], q.to || (seasons.at(-1) ?? "")];
  rows = rows.filter((r) => r.season >= from && r.season <= to);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const name = segment(r, q.segment, champion);
    groups.set(name, [...(groups.get(name) ?? []), r]);
  }
  const segments = [...groups]
    .filter(([, g]) => g.length >= 5)
    .sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1))
    .map(([key, g]) => {
      const [a, b] = [losses(g, champion), losses(g, challenger)];
      return {
        name: q.segment === "month" ? key.slice(3) : key,
        key,
        n: g.length,
        champion: mean(a),
        challenger: mean(b),
        market: mean(losses(g, "market")),
        small: g.length < MIN_SEGMENT,
        ...paired(b, a),
      };
    });
  if (q.only !== null) rows = groups.get(q.only) ?? [];
  const out = { league, seasons, from, to, n: rows.length, segments, models: {} as Record<string, unknown> };
  if (rows.length < MIN_SEGMENT) return out;
  const bins = rows.length >= 800 ? 10 : rows.length >= 200 ? 6 : 4;
  for (const key of new Set([champion, challenger, "market"]))
    out.models[key] = {
      ...summary(rows, key),
      reliability: Object.fromEntries(
        OUTCOMES.map((o, k) => [
          o,
          reliability(rows.map((r) => r.p[key][k]), rows.map((r) => +(r.y === k)), bins).map((r) => ({ ...r, ...wilson(r.obs * r.n, r.n) })),
        ]),
      ),
    };
  return {
    ...out,
    challenger_vs_champion: paired(losses(rows, challenger), losses(rows, champion)),
    champion_vs_market: paired(losses(rows, champion), losses(rows, "market")),
  };
}

/** Promotion rules, always on the full holdout. */
export async function gates(league: League, champion: string, challenger: string) {
  const from = (await core()).holdout_from[league];
  const rows = (await shared(league, champion, challenger)).filter((r) => r.season >= from);
  const n = rows.length;
  const signed = (x: number) => `${x < 0 ? "-" : "+"}${Math.abs(x).toFixed(4)}`;
  const [a, b] = [losses(rows, champion), losses(rows, challenger)];
  const d = paired(b, a);
  const ece = [champion, challenger].map((m) => summary(rows, m).ece);
  const only = (keep: (r: Row) => boolean) => {
    const at = rows.flatMap((r, i) => (keep(r) ? [i] : []));
    return { n: at.length, ...paired(at.map((i) => b[i]), at.map((i) => a[i])) };
  };
  const worse = ["season", "favourite", "stage"].flatMap((dim) =>
    [...new Set(rows.map((r) => segment(r, dim, champion)))].filter((name) => {
      const g = only((r) => segment(r, dim, champion) === name);
      return g.n >= GATE_SEGMENT && g.lo > 0;
    }),
  );
  const last = [...new Set(rows.map((r) => r.season))].sort().filter((s) => rows.filter((r) => r.season === s).length >= GATE_SEGMENT).at(-1);
  const recent = only((r) => r.season === last);
  const checks = [
    { key: "sample", label: `At least ${GATE_MATCHES.toLocaleString("en-US")} shared matches`, pass: n >= GATE_MATCHES, detail: n.toLocaleString("en-US") },
    { key: "better", label: "Lower log-loss, 95% interval below zero", pass: d.hi < 0, detail: `${signed(d.delta)} (${signed(d.lo)} to ${signed(d.hi)})` },
    {
      key: "calibration",
      label: `Calibration error not more than ${GATE_ECE} worse`,
      pass: ece[1] <= ece[0] + GATE_ECE,
      detail: `${ece[0].toFixed(4)} to ${ece[1].toFixed(4)}`,
    },
    { key: "segments", label: `No segment of ${GATE_SEGMENT}+ matches clearly worse`, pass: !worse.length, detail: worse.join(", ") || "none" },
    { key: "recent", label: "Not worse in the latest season", pass: recent.delta <= 0, detail: `${last}: ${signed(recent.delta)}` },
  ];
  return { checks, pass: checks.every((c) => c.pass), n };
}
