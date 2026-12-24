/** Reads: predictions, prices, what-ifs and in-play. Ported from service.py, scenario.py and inplay.py. */

import { FEATURES, LABELS } from "./features.ts";
import { core, type League, localDay, type Match, MARKETS, match, ms, type Player, results, type ResultRow, type Team } from "./data.ts";
import {
  brentq,
  calibrate,
  clip,
  devig,
  impliedRates,
  kelly,
  ladder,
  type Ladder,
  type Matrix,
  outcome,
  overround,
  pool,
  round,
  scoreMatrix,
  sum,
  value,
} from "./maths.ts";
import { contributions, predict, type Tree } from "./trees.ts";

export class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIN_EDGE = 0.03;
const MAX_EDGE = 0.25;
const HOUSE_MARGIN = 0.05;
const SELECTIONS = { "1x2": ["home", "draw", "away"], ah: ["home", "away"], ou: ["over", "under"] } as const;
type Market = keyof typeof SELECTIONS;

export const label = (t: Team) => ({ id: t.id, name: t.name, short: t.short, conference: t.conference });

// ---------------------------------------------------------------- prices

export type Priced = {
  selection: string;
  line: number | null;
  price: number;
  book: string;
  fair_prob: number;
  margin: number;
  captured_at: string | null;
};
export type Board = Record<Market, Priced[]>;

function realBoard(m: Match): Board {
  const board: Board = { "1x2": [], ah: [], ou: [] };
  for (const market of MARKETS) {
    const best = new Map<string, Priced>();
    for (const [, book, line, a, b, c, at] of m.quotes.filter((q) => q[0] === market)) {
      const prices = (market === "1x2" ? [a, b, c] : [a, b]) as number[];
      if (prices.some((p) => p === null || p <= 1)) continue;
      const fair = devig(prices);
      SELECTIONS[market].forEach((selection, i) => {
        const key = `${selection}${line}`;
        if (prices[i] > (best.get(key)?.price ?? 0))
          best.set(key, { selection, line, price: prices[i], book, fair_prob: fair[i], margin: overround(prices), captured_at: at || null });
      });
    }
    board[market] = [...best.values()];
  }
  return board;
}

function housePrices(lad: Ladder, board: Board) {
  const add = (market: Market, selection: string, line: number | null, p: number) =>
    board[market].push({
      selection,
      line,
      price: round(Math.max(1.01, 1 / (p * (1 + HOUSE_MARGIN))), 2),
      book: "house",
      fair_prob: p,
      margin: HOUSE_MARGIN,
      captured_at: null,
    });
  if (!board["1x2"].length) for (const s of SELECTIONS["1x2"]) add("1x2", s, null, lad["1x2"][s]);
  if (!board.ah.length) {
    const main = lad.asian_handicap.reduce((a, b) => (Math.abs(b.home_prob - 0.5) < Math.abs(a.home_prob - 0.5) ? b : a));
    add("ah", "home", main.line, main.home_prob);
    add("ah", "away", main.line, main.away_prob);
  }
  if (!board.ou.length)
    for (const r of lad.totals.filter((r) => r.line === 2.5 || r.line === 3.5)) {
      add("ou", "over", r.line, r.over_prob);
      add("ou", "under", r.line, r.under_prob);
    }
}

export async function priceBoard(m: Match): Promise<Board> {
  const board = realBoard(m);
  // always the default model, so switching models never moves the house book
  const pred = predictionOf(m, (await core()).default_model[m.league]);
  if (pred) housePrices(pred.ladder, board);
  return board;
}

/** The bookmaker's price read as expected goals. */
export function marketView(m: Match, rho: number) {
  const fair = realBoard(m)["1x2"];
  if (fair.length < 3) return null;
  const total = sum(fair.map((r) => r.fair_prob));
  const p = Object.fromEntries(fair.map((r) => [r.selection, r.fair_prob / total])) as Record<"home" | "draw" | "away", number>;
  const [home, away] = impliedRates(round(p.home, 6), round(p.away, 6), round(rho, 4));
  return { home, away, p };
}

export function closingProb(m: Match, market: string, selection: string, line: number | null): number | null {
  const q = m.close[MARKETS.indexOf(market as Market)];
  if (!q || (market !== "1x2" && q[1] !== line)) return null;
  const prices = (market === "1x2" ? q.slice(2) : q.slice(2, 4)) as number[];
  if (prices.some((p) => p === null || p <= 1)) return null;
  return devig(prices)[(SELECTIONS[market as Market] as readonly string[]).indexOf(selection)];
}

// ---------------------------------------------------------------- predictions

type Effect = { home: number; away: number; value_home: number; value_away: number };
type Rates = {
  lh: number;
  la: number;
  rho: number;
  base_lh: number;
  base_la: number;
  home_adv: number | null;
  context: Record<string, Effect>;
  as_of: string;
  model: string;
};
const SIDE = FEATURES.length;
const homeSide = (row: number[]) => row.slice(0, SIDE);
const awaySide = (row: number[]) => row.slice(SIDE);

function effects(trees: Tree[], row: number[]): Record<string, Effect> {
  const [xh, xa] = [homeSide(row), awaySide(row)];
  const [ch, ca] = [contributions(trees, xh), contributions(trees, xa)];
  return Object.fromEntries(
    FEATURES.map((f, i) => [f, { home: ch[i], away: ca[i], value_home: xh[i], value_away: xa[i] }]),
  );
}

const NEW_TEAM = -0.08;
function fromRatings(r: { mu: number; home: number; attack: Record<string, number>; defence: Record<string, number> }, m: Match) {
  const get = (x: Record<string, number>, t: string) => x[t] ?? NEW_TEAM;
  return [
    Math.exp(r.mu + r.home + get(r.attack, m.home) - get(r.defence, m.away)),
    Math.exp(r.mu + get(r.attack, m.away) - get(r.defence, m.home)),
  ];
}

export function rates(m: Match, model: string): Rates | null {
  if (m.past) {
    const x = m.past.models[model];
    const r = x?.rows[m.at];
    if (!r) return null;
    const [lh, la, base_lh, base_la, home_adv] = r;
    return { lh, la, rho: x.rho, base_lh, base_la, home_adv, context: {}, as_of: m.past.as_of[m.at]!, model };
  }
  const f = m.live!;
  const v = f.variants[model] ?? {};
  let [base_lh, base_la] = fromRatings(f.ratings, m);
  let [lh, la, home_adv, context] = [base_lh, base_la, f.ratings.home, {} as Record<string, Effect>];
  const rho = v.rho ?? f.rho;
  if (model === "mls_goals" && v.ratings) {
    [base_lh, base_la] = fromRatings(v.ratings, m);
    [lh, la, home_adv] = [base_lh, base_la, v.ratings.home];
  } else if (model !== "mls_xg") {
    const row = f.context![m.at]!;
    lh *= Math.exp(predict(f.trees!, homeSide(row)));
    la *= Math.exp(predict(f.trees!, awaySide(row)));
    context = effects(f.trees!, row);
  }
  if (model === "mls_cal" && v.calibration) [lh, la] = calibrate(v.calibration, lh, la);
  else if (model === "mls_blend" && v.weight !== undefined) {
    const mv = marketView(m, rho);
    if (mv) [lh, la] = pool(lh, la, mv.home, mv.away, v.weight);
  }
  return { lh, la, rho, base_lh, base_la, home_adv, context, as_of: f.as_of, model };
}

type Lineup = { [k: string]: number | string[] };
export function asPrediction(r: Rates, lineup: Lineup | null = null) {
  const mat = scoreMatrix(r.lh, r.la, r.rho);
  const json = {
    model: r.model,
    as_of: r.as_of,
    lam_h: r.lh,
    lam_a: r.la,
    rho: r.rho,
    base_lam_h: r.base_lh,
    base_lam_a: r.base_la,
    ladder: ladder(mat),
    context: r.context,
    lineup,
  };
  return { json, mat, ladder: json.ladder };
}
type Prediction = ReturnType<typeof asPrediction>;

function apart(m: Match, absent: string[], lh: number, la: number): [number, number, Lineup] {
  const out = (t: string) => (m.live!.players[t] ?? []).filter((p) => absent.includes(p[0]));
  const [ho, ao] = [out(m.home), out(m.away)];
  const attack = (ps: Player[]) => Math.min(sum(ps.map((p) => p[5])), 0.25);
  const defence = (ps: Player[]) => Math.min(sum(ps.map((p) => p[6] + p[7])), 0.45);
  const [ha, aa, hd, ad] = [attack(ho), attack(ao), defence(ho), defence(ao)];
  const [nh, na] = [lh * (1 - ha) + ad, la * (1 - aa) + hd];
  const lineup = {
    home_attack_loss: ha,
    away_attack_loss: aa,
    home_defence_loss: hd,
    away_defence_loss: ad,
    delta_lh: nh - lh,
    delta_la: na - la,
    absent: [...ho, ...ao].map((p) => p[1]),
  };
  return [nh, na, lineup];
}

export function predictionOf(m: Match, model: string, absent: string[] = []): Prediction | null {
  const r = rates(m, model);
  if (!r) return null;
  let lineup = null;
  if (absent.length && m.live) [r.lh, r.la, lineup] = apart(m, absent, r.lh, r.la);
  return asPrediction(r, lineup);
}

const WHY = {
  house: "house price = model price minus a 5% margin (no real bookmaker price yet)",
  pass: "below the 3% minimum edge",
  caution: "edge this large usually means the model is missing news (lineups, injuries)",
  value: "model price beats the market by more than the threshold",
};
export function valueRows(pred: Prediction, board: Partial<Board>) {
  return MARKETS.flatMap((market) =>
    (board[market] ?? []).map((it) => {
      const { prob, ev } = value(pred.mat, pred.ladder["1x2"], market, it.selection, it.line, it.price);
      const verdict: keyof typeof WHY = it.book === "house" ? "house" : ev < MIN_EDGE ? "pass" : ev > MAX_EDGE ? "caution" : "value";
      return {
        market: market as string,
        selection: it.selection,
        line: it.line,
        price: it.price,
        book: it.book,
        model_prob: prob,
        market_prob: it.fair_prob,
        fair_price: prob > 0 ? 1 / prob : null,
        ev,
        verdict,
        why: WHY[verdict],
        kelly_stake_pct: verdict === "value" ? kelly((1 + ev) / it.price, it.price) * 100 : 0,
      };
    }),
  ).sort((a, b) => b.ev - a.ev);
}

// ---------------------------------------------------------------- match pages

export async function card(m: Match, reveal: boolean, model: string) {
  const c = await core();
  const pred = predictionOf(m, model);
  const board = await priceBoard(m);
  return {
    id: m.id,
    league: m.league,
    season: m.season,
    kickoff: `${m.kickoff}Z`,
    time_known: m.league !== "EPL" || !m.kickoff.endsWith("T00:00:00"), // older results have a date only
    day: localDay(m),
    status: m.status,
    open: m.mode === "replay" ? !reveal : m.status === "scheduled" && ms(m.kickoff) > ms(c.now),
    stage: m.stage,
    knockout: m.knockout,
    venue: m.venue,
    home: label(c.teams[m.home]),
    away: label(c.teams[m.away]),
    score: reveal ? { home: m.goals![0], away: m.goals![1], home_xg: m.xg[0], away_xg: m.xg[1] } : null,
    prediction: pred && { xg_home: pred.ladder.xg_home, xg_away: pred.ladder.xg_away, p: pred.ladder["1x2"] },
    prices_1x2: Object.fromEntries(board["1x2"].map((r) => [r.selection, { price: r.price, book: r.book }])),
    markets_available: MARKETS.filter((k) => board[k].length),
    moved: reveal && m.mode === "replay" ? lineMove(m, board) : null,
    best_value: (pred && valueRows(pred, board).find((v) => v.verdict === "value")) ?? null,
  };
}

/** How far each result moved from the opening price taken to the close, as a chance without the margin. */
function lineMove(m: Match, board: Board) {
  if (m.timing !== "open" || !board["1x2"].length) return null;
  const moved = board["1x2"].map((r) => [r.selection, closingProb(m, "1x2", r.selection, null), r.fair_prob] as const);
  return moved.some((x) => x[1] === null) ? null : Object.fromEntries(moved.map(([k, c, o]) => [k, c! - o]));
}

const newest = (a: ResultRow, b: ResultRow) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0);
async function background(m: Match) {
  const before = (await results(m.league)).filter((r) => r[1] < m.kickoff).sort(newest);
  const of = (t: string) => before.filter((r) => r[2] === t || r[3] === t).slice(0, 5);
  const pair = before
    .filter((r) => (r[2] === m.home && r[3] === m.away) || (r[2] === m.away && r[3] === m.home))
    .slice(0, 6);
  return { home: of(m.home), away: of(m.away), pair };
}

/** Matches whose scores the match page gives away. */
export async function shownResults(m: Match): Promise<number[]> {
  const b = await background(m);
  return [...b.home, ...b.away, ...b.pair].map((r) => r[0]);
}

const dateOf = (league: League, r: ResultRow) => localDay({ league, kickoff: r[1] });
function form(rows: ResultRow[], team: string, league: League, teams: Record<string, Team>) {
  return rows.map((r) => {
    const home = r[2] === team;
    const [gf, ga, xgf, xga] = home ? [r[4], r[5], r[6], r[7]] : [r[5], r[4], r[7], r[6]];
    return {
      date: dateOf(league, r),
      opponent: teams[home ? r[3] : r[2]].short,
      venue: home ? "H" : "A",
      gf,
      ga,
      xgf,
      xga,
      result: gf > ga ? "W" : gf === ga ? "D" : "L",
    };
  });
}

const lineupOptions = (players: Player[]) =>
  players.slice(0, 14).map(([player_id, name, position, minutes, share, attack, defence, gk, replacement]) => ({
    player_id,
    name,
    position,
    minutes,
    minutes_share: round(share, 2),
    attack_loss_pct: round(attack * 100, 1),
    defence_loss: round(defence + gk, 3),
    replacement,
  }));

export async function detail(m: Match, reveal: boolean, model: string, absent: string[]) {
  const c = await core();
  const pred = predictionOf(m, model, absent);
  const board = await priceBoard(m);
  const past = await background(m);
  return {
    ...(await card(m, reveal && m.status === "final", model)),
    mode: m.mode,
    form: { home: form(past.home, m.home, m.league, c.teams), away: form(past.away, m.away, m.league, c.teams) },
    h2h: past.pair.map((r) => ({
      date: dateOf(m.league, r),
      home: c.teams[r[2]].short,
      away: c.teams[r[3]].short,
      score: `${r[4]}-${r[5]}`,
      xg: r[6] === null ? null : `${round(r[6], 2).toFixed(2)}-${round(r[7]!, 2).toFixed(2)}`,
    })),
    board,
    ...(pred && {
      model: pred.json,
      values: valueRows(pred, board),
      model_name: c.models.find((x) => x[0] === model)![2],
      controls: await controls(m, model),
      market: marketView(m, pred.json.rho),
    }),
    price: m.timing,
    ...(reveal &&
      m.goals && {
        closing: Object.fromEntries(SELECTIONS["1x2"].map((o) => [o, closingProb(m, "1x2", o, null)])),
        half_time: m.half_time,
        events: m.events,
      }),
    ...(m.live && {
      lineup_options: { home: lineupOptions(m.live.players[m.home] ?? []), away: lineupOptions(m.live.players[m.away] ?? []) },
    }),
  };
}

// ---------------------------------------------------------------- what-if

export type Inputs = {
  absent: string[];
  rest_home: number | null;
  rest_away: number | null;
  neutral: boolean;
  altitude_m: number | null;
  turf: boolean | null;
  knockout: boolean | null;
  goals_pct: number;
  home_pct: number;
  away_pct: number;
  market_weight: number;
};
const CONTEXT = ["rest_home", "rest_away", "altitude_m", "turf", "knockout"] as const;
const PLAIN: Inputs = {
  absent: [],
  rest_home: null,
  rest_away: null,
  neutral: false,
  altitude_m: null,
  turf: null,
  knockout: null,
  goals_pct: 0,
  home_pct: 0,
  away_pct: 0,
  market_weight: 0,
};
const LIMITS = {
  rest_home: [2, 14],
  rest_away: [2, 14],
  altitude_m: [0, 3000],
  goals_pct: [-40, 40],
  home_pct: [-50, 50],
  away_pct: [-50, 50],
  market_weight: [0, 1],
} as const;

export function readInputs(body: unknown): Inputs {
  const x = { ...PLAIN, ...(body as Partial<Inputs>) };
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const v = x[k as keyof typeof LIMITS];
    if (v !== null && !(typeof v === "number" && v >= lo && v <= hi)) throw new Refused(422, `${k} goes from ${lo} to ${hi}`);
  }
  if (!Array.isArray(x.absent) || x.absent.length > 22) throw new Refused(422, "at most 22 players out");
  return x;
}

function contextModel(m: Match, model: string): { trees: Tree[]; row: number[] } | null {
  if (!["mls_v1", "mls_cal", "mls_blend"].includes(model)) return null;
  const f = m.live ?? m.past!;
  const row = f.context?.[m.at];
  return f.trees && row ? { trees: f.trees, row } : null;
}

/** Kilometres above 1,000 m. */
const altitude = (metres: number) => round(Math.max(0, metres - 1000) / 1000, 2);

function changed(row: number[], x: Inputs, m: Match, teams: Record<string, Team>): number[] {
  const out = [...row];
  const put = (name: string, home: number | null, away: number | null) => {
    const i = FEATURES.indexOf(name);
    if (home !== null) out[i] = home;
    if (away !== null) out[SIDE + i] = away;
  };
  put("rest_own", x.rest_home, x.rest_away);
  put("rest_opp", x.rest_away, x.rest_home);
  if (x.turf !== null) put("venue_turf", +x.turf, +x.turf);
  if (x.knockout !== null) put("knockout", +x.knockout, +x.knockout);
  if (x.altitude_m !== null) {
    const alt = altitude(x.altitude_m);
    const low = (t: string) => teams[t].altitude_m !== null && altitude(teams[t].altitude_m!) === 0;
    put("venue_altitude", alt, alt);
    put("altitude_unaccustomed", low(m.home) && x.neutral ? alt : 0, low(m.away) ? alt : 0);
  }
  if (x.neutral) put("is_home", 0, null);
  return out;
}

export async function controls(m: Match, model: string) {
  const cm = contextModel(m, model);
  const r = rates(m, model);
  const get = (row: number[], name: string, side = 0) => row[side * SIDE + FEATURES.indexOf(name)];
  return {
    context: cm !== null,
    neutral: r !== null,
    lineups: m.mode === "live",
    market: marketView(m, r?.rho ?? -0.05) !== null,
    ...(cm && {
      now: {
        rest_home: round(get(cm.row, "rest_own")),
        rest_away: round(get(cm.row, "rest_own", 1)),
        altitude_m: (await core()).teams[m.home].altitude_m ?? 0,
        turf: !!get(cm.row, "venue_turf"),
        knockout: !!get(cm.row, "knockout"),
      },
    }),
  };
}

/** The smallest change in expected goals that takes this selection's expected return to zero. */
function breakeven(lh: number, la: number, rho: number, row: { market: string; selection: string; line: number | null; price: number }) {
  const gap = row.market === "ah" || (row.market === "1x2" && row.selection !== "draw");
  const at = (x: number): [number, number] => {
    if (!gap) return [lh * Math.exp(x), la * Math.exp(x)];
    const share = 1 / (1 + Math.exp(-(Math.log(lh / la) + x)));
    return [(lh + la) * share, (lh + la) * (1 - share)];
  };
  const f = (x: number) => {
    const mat = scoreMatrix(...at(x), rho);
    return value(mat, outcome(mat), row.market, row.selection, row.line, row.price).ev;
  };
  const xs = Array.from({ length: 49 }, (_, i) => (i === 48 ? 1.2 : -1.2 + i * (2.4 / 48)));
  const ys = xs.map(f);
  const roots = xs.slice(1).flatMap((x, i) => (ys[i] <= 0 !== ys[i + 1] <= 0 ? [brentq(f, xs[i], x, 1e-4)] : []));
  if (!roots.length) return null;
  const [home, away] = at(roots.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)));
  return { kind: gap ? "gap" : "goals", home, away, shift: gap ? home - lh : home + away - lh - la };
}

/** Calibration and blend, replayed on the changed rates. */
function tail(m: Match, model: string, r: Rates, lh: number, la: number, touched: boolean, plain: string): [number, number, string | null] {
  if (!/_(cal|blend)$/.test(model)) return [lh, la, null];
  const blend = model.endsWith("blend");
  if (m.live) {
    const v = m.live.variants[model] ?? {};
    if (v.calibration) [lh, la] = calibrate(v.calibration, lh, la);
    else if (v.weight !== undefined) {
      const mv = marketView(m, r.rho);
      if (mv) [lh, la] = pool(lh, la, mv.home, mv.away, v.weight);
    }
  } else if (!touched) [lh, la] = [r.lh, r.la];
  else {
    const p = rates(m, plain)!;
    const w = blend ? m.past!.blend_weight : 1;
    [lh, la] = [r.lh * (lh / p.lh) ** w, r.la * (la / p.la) ** w];
  }
  return [lh, la, blend ? "blend" : "calibration"];
}

export async function scenario(m: Match, model: string, x: Inputs) {
  const r = rates(m, model);
  if (!r) throw new Refused(404, "no prediction for this match");
  const c = await core();
  const base = asPrediction({ ...r });
  const can = await controls(m, model);
  const ignored: string[] = [];
  const steps: { key: string; home: number; away: number }[] = [];
  const step = (key: string) => steps.push({ key, home: lh, away: la });
  const context = x.neutral || CONTEXT.some((k) => x[k] !== null);

  let [lh, la] = [r.base_lh, r.base_la];
  if (x.neutral && r.home_adv !== null) lh *= Math.exp(-r.home_adv);
  step("ratings");

  const cm = contextModel(m, model);
  if (cm) {
    const row = context ? changed(cm.row, x, m, c.teams) : cm.row;
    lh *= Math.exp(predict(cm.trees, homeSide(row)));
    la *= Math.exp(predict(cm.trees, awaySide(row)));
    step("context");
    r.context = effects(cm.trees, row);
  } else ignored.push(...CONTEXT.filter((k) => x[k] !== null));

  let extra: string | null;
  [lh, la, extra] = tail(m, model, r, lh, la, context, c.default_model[m.league]);
  if (extra) step(extra);

  let lineup: Lineup | null = null;
  if (x.absent.length && can.lineups) {
    [lh, la, lineup] = apart(m, x.absent, lh, la);
    step("absences");
  } else if (x.absent.length) ignored.push("absent");
  if (x.goals_pct) {
    [lh, la] = [lh * (1 + x.goals_pct / 100), la * (1 + x.goals_pct / 100)];
    step("goals");
  }
  if (x.home_pct || x.away_pct) {
    [lh, la] = [lh * (1 + x.home_pct / 100), la * (1 + x.away_pct / 100)];
    step("judgement");
  }
  const mv = marketView(m, r.rho);
  if (x.market_weight && mv) {
    [lh, la] = pool(lh, la, mv.home, mv.away, 1 - x.market_weight);
    step("market");
  } else if (x.market_weight) ignored.push("market_weight");

  [r.lh, r.la] = [clip(lh, 0.05, 6), clip(la, 0.05, 6)];
  const now = asPrediction(r, lineup);
  const board = await priceBoard(m);
  const before = new Map(valueRows(base, board).map((v) => [`${v.market}${v.selection}${v.line}`, v]));
  return {
    model: now.json,
    base: {
      home: base.json.lam_h,
      away: base.json.lam_a,
      p: base.ladder["1x2"],
      totals: base.ladder.totals,
      asian_handicap: base.ladder.asian_handicap,
    },
    market: mv,
    steps,
    rows: valueRows(now, board).map((v) => {
      const b = before.get(`${v.market}${v.selection}${v.line}`)!;
      return {
        ...v,
        base_prob: b.model_prob,
        base_ev: b.ev,
        base_verdict: b.verdict,
        breakeven: v.book === "house" ? null : breakeven(r.lh, r.la, r.rho, v),
      };
    }),
    ignored,
    controls: can,
  };
}

// ---------------------------------------------------------------- in play

export type State = { minute: number; home: number; away: number; red_home: number; red_away: number };

function remaining(r: Rates, m: Match, s: State): [number, number, number] {
  const p = (m.live ?? m.past!).profile;
  const t = clip(s.minute, 0, 90);
  const left = t <= 45 ? p.first_half * (1 - t / 45) + 1 - p.first_half : ((1 - p.first_half) * (90 - t)) / 45;
  const state = (own: number, opp: number) => (own > opp ? p.lead : own < opp ? p.trail : p.level) ** Math.min(1, t / 45);
  const reds = (own: number, opp: number) => (2 / 3) ** own * (5 / 4) ** opp;
  return [
    r.lh * left * state(s.home, s.away) * reds(s.red_home, s.red_away),
    r.la * left * state(s.away, s.home) * reds(s.red_away, s.red_home),
    left,
  ];
}

function finalMatrix(r: Rates, m: Match, s: State): Matrix {
  const [rh, ra, left] = remaining(r, m, s);
  // the low-score correction belongs to 0-0 and fades with the time left
  const rem = scoreMatrix(rh, ra, s.home === 0 && s.away === 0 ? r.rho * left : 0);
  const n = rem.n + Math.max(s.home, s.away);
  const out = new Float64Array(n * n);
  for (let i = 0; i < rem.n; i++) for (let j = 0; j < rem.n; j++) out[(i + s.home) * n + j + s.away] = rem.m[i * rem.n + j];
  return { n, m: out };
}

export function inPlay(m: Match, model: string, s: State, reveal: boolean) {
  const r = rates(m, model);
  if (!r) throw new Refused(404, "no prediction for this match");
  const [rh, ra] = remaining(r, m, s);
  const lad = ladder(finalMatrix(r, m, s));
  const any = 1 - Math.exp(-(rh + ra));
  const share = rh + ra > 0 ? rh / (rh + ra) : 0;
  const events = reveal && m.goals ? m.events : null;
  const count = (t: number, kind: string, side: string) =>
    events!.filter((e) => e.minute <= t && e.kind === kind && e.side === side).length;
  return {
    minute: s.minute,
    score: [s.home, s.away],
    left: { home: rh, away: ra },
    p: lad["1x2"],
    btts: lad.btts,
    totals: lad.totals.filter((t) => [1.5, 2.5, 3.5, 4.5].includes(t.line) && t.line > s.home + s.away),
    next_goal: { home: any * share, none: 1 - any, away: any * (1 - share) },
    top_scores: lad.top_scores.slice(0, 5),
    pregame: asPrediction(r).ladder["1x2"],
    timeline: events && {
      events,
      path: Array.from({ length: 91 }, (_, minute) => {
        const at = {
          minute,
          home: count(minute, "goal", "home"),
          away: count(minute, "goal", "away"),
          red_home: count(minute, "red", "home"),
          red_away: count(minute, "red", "away"),
        };
        const p = outcome(finalMatrix(r, m, at));
        return { minute, home: round(p.home, 4), draw: round(p.draw, 4), away: round(p.away, 4) };
      }),
    },
  };
}

// ---------------------------------------------------------------- match note

/** The template the API uses without a key. The page labels it as a sample. */
export async function note(m: Match, model: string, absent: string[]) {
  const pred = predictionOf(m, model, absent);
  if (!pred) throw new Refused(404, "no prediction for this match");
  const { json, ladder: lad } = pred;
  const n = (x: number, d: number) => {
    const t = String(round(x, d));
    return t.includes(".") ? t : `${t}.0`;
  };
  const percent = (x: number, d = 0) => `${round(x * 100, d).toFixed(d)}%`;
  const plus = (x: number, d: number) => `${x < 0 ? "-" : "+"}${Math.abs(round(x, d)).toFixed(d)}`;
  const parts = [
    `The model expects ${n(lad.xg_home, 2)} goals for the home side and ${n(lad.xg_away, 2)} for the visitors ` +
      `(team strength alone: ${n(json.base_lam_h, 2)} v ${n(json.base_lam_a, 2)}).`,
  ];
  const moved = Object.entries(json.context)
    .flatMap(([f, e]) => (["home", "away"] as const).map((side) => ({ f, side, x: e[side] })))
    .filter((e) => Math.abs(e.x) >= 0.01)
    .map((e) => ({ ...e, effect: round((2.718281828 ** e.x - 1) * 100, 1) }))
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
    .slice(0, 3);
  if (moved.length)
    parts.push(
      `Context adjustments: ${moved.map((e) => `${LABELS[e.f]} ${e.effect > 0 ? "+" : ""}${n(e.effect, 1)}% for the ${e.side} side`).join("; ")}.`,
    );
  const out = json.lineup?.absent as string[] | undefined;
  if (out?.length)
    parts.push(
      `Absences (${out.join(", ")}) move expected goals by ${plus(json.lineup!.delta_lh as number, 2)} (home) and ${plus(json.lineup!.delta_la as number, 2)} (away).`,
    );
  const p = lad["1x2"];
  const three = (x: number) => percent(round(x, 3));
  parts.push(`That gives home ${three(p.home)}, draw ${three(p.draw)}, away ${three(p.away)}.`);
  const v = valueRows(pred, await priceBoard(m)).slice(0, 6).find((r) => r.verdict === "value");
  parts.push(
    v
      ? `Best edge: ${v.market.toUpperCase()} ${v.selection}${v.line === null ? "" : ` ${v.line < 0 ? "" : "+"}${v.line}`} at ${n(v.price, 3)} (${v.book}), ` +
          `model ${percent(round(v.model_prob, 3), 1)} vs market ${percent(round(v.market_prob, 3), 1)}, EV ${plus(round(v.ev, 3) * 100, 1)}%. ` +
          "Verdict: small edge. Closing prices are efficient, so treat it as an opinion, not a certainty."
      : "No selection clears the 3% edge threshold against the market. Verdict: pass.",
  );
  return { source: "offline", model: "template", text: parts.join(" ") };
}

export async function find(id: number): Promise<Match> {
  const m = Number.isInteger(id) ? await match(id) : undefined;
  if (!m) throw new Refused(404, "no such match");
  return m;
}
export type { League };
