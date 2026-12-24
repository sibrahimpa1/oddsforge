/** The visitor's player, kept in this browser only. Rules ported from betting/service.py and desk.py. */

import { core, type Core, type League, localDay, type Match, ms } from "./data.ts";
import { type Board, closingProb, find, type Inputs, predictionOf, priceBoard, Refused, scenario, valueRows } from "./engine.ts";
import { gates, paired, valid } from "./lab.ts";
import { mean, round, settleLeg, sum } from "./maths.ts";

type Leg = {
  match_id: number;
  home: string;
  away: string;
  league: League;
  kickoff: string;
  market: string;
  selection: string;
  line: number | null;
  odds: number;
  model_prob: number | null;
  market_prob?: number | null; // missing on bets placed before it was kept
  result: string | null;
  score: string | null;
};
type Bet = {
  id: number;
  kind: "single" | "acca";
  mode: "live" | "replay";
  stake: number;
  odds: number;
  status: string;
  payout: number;
  model_ev: number | null;
  model: string;
  clv: number | null;
  placed_at: string;
  settled_at: string | null;
  legs: Leg[];
  request: string | null;
};
type Saved = {
  id: number;
  match_id: number;
  name: string;
  model: string;
  inputs: Inputs;
  result: { mode: string; home: number; away: number; p: Three; over_2_5: number; base_p: Three; market_p: Three | null };
  blind: boolean;
  at: string;
};
type Three = Record<"home" | "draw" | "away", number>;
type Pair = { daily_loss: number; max_stake: number };
export type Player = {
  data: string;
  token: string;
  name: string;
  bankroll: number;
  next: number;
  bets: Bet[];
  revealed: string[];
  seen: number[];
  saved: Saved[];
  changes: { league: League; action: "promote" | "rollback"; model: string; previous: string; at: string }[];
  limits: Pair & { pending: Pair | null; pending_at: string | null; break_until: string | null };
};

// ---------------------------------------------------------------- storage

export const STORE = "oddsforge_demo";
let memory: string | null = null; // private windows may refuse storage; the visit still works
function raw(): string | null {
  try {
    return window.localStorage.getItem(STORE) ?? memory;
  } catch {
    return memory;
  }
}
function put(text: string | null) {
  memory = text;
  try {
    if (text === null) window.localStorage.removeItem(STORE);
    else window.localStorage.setItem(STORE, text);
  } catch {}
}

/** Read fresh for every request, so two tabs work on the same player. */
export function current(token: string | null): Player | null {
  try {
    const p = JSON.parse(raw() ?? "null") as Player | null;
    // match numbers belong to one data snapshot, so a player of another one is let go
    return p && token && p.token === token && p.data === process.env.NEXT_PUBLIC_DATA ? p : null;
  } catch {
    return null;
  }
}
const save = (p: Player) => put(JSON.stringify(p));

/** Another request may have saved while this one waited for a file: read again, change and save without waiting. */
function fresh(p: Player): Player {
  const q = current(p.token);
  if (!q) throw bad("create a player first (POST /api/players)", 401);
  return q;
}

/** Forget everything in this browser. Returns what brings it back. */
export function reset(): () => void {
  const before = raw();
  put(null);
  return () => put(before);
}

const now = () => new Date().toISOString().slice(0, -1);
const HOUR = 3600e3;
const later = (time: number) => new Date(Date.now() + time).toISOString().slice(0, -1);
const short = (c: Core, team: string) => c.teams[team].short;
const bad = (message: string, status = 400) => new Refused(status, message);
const oneLine = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");

export async function create(name: unknown) {
  const { rules } = await core();
  const letters = String(name).normalize("NFKC").replace(/[^\p{L}\p{M}\p{N} \-_.']|\p{Default_Ignorable_Code_Point}/gu, "");
  const clean = [...oneLine(letters)].slice(0, 32).join("").trim();
  if (clean.length < 2) throw bad("name must be at least 2 characters");
  const p: Player = {
    data: process.env.NEXT_PUBLIC_DATA ?? "",
    token: `demo-${crypto.randomUUID?.() ?? Date.now()}`,
    name: clean,
    bankroll: rules.starting_bankroll,
    next: 1,
    bets: [],
    revealed: [],
    seen: [],
    saved: [],
    changes: [],
    limits: { daily_loss: rules.daily_loss_limit, max_stake: rules.max_stake_abs, pending: null, pending_at: null, break_until: null },
  };
  save(p);
  return { name: p.name, token: p.token, bankroll: p.bankroll };
}

// ---------------------------------------------------------------- what the player knows

const dayKey = (m: { league: League; kickoff: string }) => `${m.league}:${localDay(m)}`;

export async function revealed(p: Player | null, m: Match): Promise<boolean> {
  return !!p?.revealed.includes(dayKey(m)) || (await core()).latest.some((r) => r[0] === m.id);
}
export function markSeen(token: string, ids: number[]) {
  const p = current(token);
  if (!p || ids.every((i) => p.seen.includes(i))) return;
  p.seen = [...new Set([...p.seen, ...ids])].sort((a, b) => a - b);
  save(p);
}

// ---------------------------------------------------------------- limits

function due(p: Player) {
  const l = p.limits;
  if (l.pending && ms(l.pending_at!) <= Date.now()) p.limits = { ...l, ...l.pending, pending: null, pending_at: null };
  return p.limits;
}
function lostToday(p: Player) {
  const recent = p.bets.filter((b) => ms(b.placed_at) >= Date.now() - 24 * HOUR);
  return Math.max(0, sum(recent.map((b) => b.stake)) - sum(recent.map((b) => (b.status === "open" ? 0 : b.payout))));
}
const onBreak = (p: Player) => p.limits.break_until !== null && ms(p.limits.break_until) > Date.now();
const mostPerBet = (p: Player, c: Core) => round(Math.min(due(p).max_stake, c.rules.max_stake_abs, p.bankroll * c.rules.max_stake_fraction), 2);

export async function limits(p: Player) {
  const { rules } = await core();
  const l = due(p);
  return {
    daily_loss: l.daily_loss,
    max_stake: l.max_stake,
    most: { daily_loss: rules.daily_loss_limit, max_stake: rules.max_stake_abs },
    lost_last_24h: round(lostToday(p), 2),
    pending: l.pending && { ...l.pending, at: `${l.pending_at}Z` },
    break_until: onBreak(p) ? `${l.break_until}Z` : null,
  };
}

/** Each limit moves on its own: down now, up in 24 hours. */
export async function setLimits(p: Player, { daily_loss, max_stake }: Pair) {
  const { rules } = await core();
  const ok = (x: number, most: number) => typeof x === "number" && x >= 0 && x <= most;
  if (!ok(daily_loss, rules.daily_loss_limit) || !ok(max_stake, rules.max_stake_abs))
    throw bad(`limits go from 0 to ${rules.daily_loss_limit} a day and ${rules.max_stake_abs} a bet`);
  p = fresh(p);
  const l = due(p);
  const up = daily_loss > l.daily_loss || max_stake > l.max_stake;
  p.limits = {
    ...l,
    daily_loss: Math.min(l.daily_loss, daily_loss),
    max_stake: Math.min(l.max_stake, max_stake),
    pending: up ? { daily_loss, max_stake } : null,
    pending_at: up ? later(24 * HOUR) : null,
  };
  save(p);
  return limits(p);
}

export async function takeBreak(p: Player, days: number) {
  if (![1, 7, 30].includes(days)) throw bad("a break is 1, 7 or 30 days", 422);
  const until = later(days * 24 * HOUR);
  const l = due(p);
  p.limits = { ...l, break_until: l.break_until && l.break_until > until ? l.break_until : until };
  save(p);
  return limits(p);
}

// ---------------------------------------------------------------- model in charge

function stack(p: Player | null, c: Core, league: League): string[] {
  const out = [c.default_model[league]];
  for (const h of p?.changes ?? []) {
    if (h.league !== league) continue;
    if (h.action === "promote") out.push(h.model);
    else if (out.length > 1) out.pop();
  }
  return out;
}
export const modelFor = async (p: Player | null, league: League) => stack(p, await core(), league).at(-1)!;

export async function desk(p: Player | null, league: League) {
  const c = await core();
  const s = stack(p, c, league);
  return {
    league,
    model: s.at(-1),
    can_roll_back: s.length > 1,
    models: c.models
      .filter((m) => m[1] === league)
      .map(([key, , name, about]) => ({ key, name, about, default: c.default_model[league] === key })),
    history: (p?.changes ?? [])
      .filter((h) => h.league === league)
      .map(({ action, model, previous, at }) => ({ action, model, previous, at: `${at}Z` }))
      .reverse(),
  };
}

export async function promote(p: Player, league: League, model: string) {
  await valid(league, model).catch(() => {
    throw bad("unknown model", 409);
  });
  const c = await core();
  const inCharge = stack(p, c, league).at(-1)!;
  if (model === inCharge) throw bad(`${c.models.find((m) => m[0] === model)![2]} is already in charge`, 409);
  const g = await gates(league, inCharge, model);
  if (!g.pass) throw bad(`not promoted, failed: ${g.checks.filter((x) => !x.pass).map((x) => x.label).join("; ")}`, 409);
  p = fresh(p);
  if (stack(p, c, league).at(-1) !== inCharge) throw bad("the model in charge changed, try again", 409);
  p.changes.push({ league, action: "promote", model, previous: inCharge, at: now() });
  save(p);
  return desk(p, league);
}

export async function rollback(p: Player, league: League) {
  const c = await core();
  p = fresh(p);
  const s = stack(p, c, league);
  if (s.length === 1) throw bad("nothing to roll back", 409);
  p.changes.push({ league, action: "rollback", model: s.at(-2)!, previous: s.at(-1)!, at: now() });
  save(p);
  return desk(p, league);
}

// ---------------------------------------------------------------- saved what-ifs

export async function saveScenario(p: Player, m: Match, name: unknown, inputs: Inputs) {
  const model = await modelFor(p, m.league);
  const out = await scenario(m, model, inputs);
  const c = await core();
  p = fresh(p);
  const known = p.revealed.includes(dayKey(m)) || c.latest.some((r) => r[0] === m.id) || p.seen.includes(m.id);
  const blind = m.mode === "live" ? m.status === "scheduled" && ms(m.kickoff) > ms(c.now) : !known;
  if (p.saved.filter((x) => x.match_id === m.id).length >= 12) throw bad("at most 12 saved what-ifs per match");
  const lad = out.model.ladder;
  const row: Saved = {
    id: p.next++,
    match_id: m.id,
    name: [...oneLine(String(name).normalize("NFKC").replace(/[\p{C}\p{Z}]/gu, " "))].slice(0, 48).join("") || "What-if",
    model,
    inputs,
    result: {
      mode: m.mode,
      home: out.model.lam_h,
      away: out.model.lam_a,
      p: lad["1x2"],
      over_2_5: lad.totals.find((t) => t.line === 2.5)!.over_prob,
      base_p: out.base.p,
      market_p: out.market?.p ?? null,
    },
    blind,
    at: `${now()}Z`,
  };
  p.saved.push(row);
  save(p);
  return row;
}
export function deleteScenario(p: Player, id: number) {
  if (!p.saved.some((x) => x.id === id)) throw bad("no such what-if", 404);
  p.saved = p.saved.filter((x) => x.id !== id);
  save(p);
}

/** Did the player's own adjustments beat the plain model? The last one saved before the result counts. */
export async function calls(p: Player) {
  const c = await core();
  const last = new Map<number, Saved>();
  for (const x of p.saved) if (x.blind) last.set(x.match_id, x);
  const rows = [];
  for (const x of last.values()) {
    const m = await find(x.match_id);
    if (!m.goals || !p.revealed.includes(dayKey(m))) continue;
    const [h, a] = m.goals;
    const o = h > a ? "home" : h === a ? "draw" : "away";
    const loss = (q: Three) => -Math.log(Math.max(q[o], 1e-12));
    rows.push({
      match_id: m.id,
      home: short(c, m.home),
      away: short(c, m.away),
      score: `${h}-${a}`,
      name: x.name,
      you: loss(x.result.p),
      model: loss(x.result.base_p),
      market: x.result.market_p && loss(x.result.market_p),
    });
  }
  const [you, model] = [rows.map((r) => r.you), rows.map((r) => r.model)];
  return {
    n: rows.length,
    waiting: last.size - rows.length,
    rows: rows.slice().reverse().slice(0, 50),
    ...(rows.length && { you: mean(you), model: mean(model), delta: paired(you, model) }),
  };
}

// ---------------------------------------------------------------- bets

type LegIn = { match_id: number; market: string; selection: string; line?: number | null; expected_price?: number | null };
export type BetIn = { legs: LegIn[]; stake: number; mode: "live" | "replay" };

const betJson = ({ request: _, ...b }: Bet) => ({ ...b, profit: b.status === "open" ? null : round(b.payout - b.stake, 2) });
export const bets = (p: Player) => p.bets.slice().reverse().slice(0, 200).map(betJson);

const request = (b: BetIn | Bet) => JSON.stringify([b.mode, round(Number(b.stake), 2), b.legs.map((l) => [l.match_id, l.market, l.selection])]);

export async function placeBet(token: string, body: BetIn, key: string | null) {
  const c = await core();
  // everything slow first: from the fresh read below to the save nothing else can run
  const known = new Map<number, { m: Match; board: Board; model: string }>();
  for (const id of new Set(body.legs.map((l) => l.match_id))) {
    const m = await find(id).catch(() => null);
    if (m) known.set(id, { m, board: await priceBoard(m), model: await modelFor(current(token), m.league) });
  }
  const p = current(token);
  if (!p) throw bad("create a player first (POST /api/players)", 401);
  const done = key && p.bets.find((b) => b.request === key);
  if (done && request(done) !== request(body)) throw bad("this request key was already used for a different bet", 409);
  if (done) return { bet: betJson(done), bankroll: p.bankroll };

  const { legs, mode } = body;
  const stake = Number(body.stake);
  if (!legs.length) throw bad("the slip is empty");
  if (legs.length > c.rules.max_acca_legs) throw bad(`at most ${c.rules.max_acca_legs} legs in an accumulator`);
  if (new Set(legs.map((l) => l.match_id)).size !== legs.length)
    throw bad("one leg per match: same-match legs are correlated and not allowed");
  if (!Number.isFinite(stake) || round(stake, 2) <= 0) throw bad("stake must be positive");
  const own = due(p);
  if (onBreak(p)) {
    const t = new Date(ms(own.break_until!)).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
    throw bad(`you are on a break until ${t.replace(",", "")} UTC`);
  }
  const most = mostPerBet(p, c);
  if (stake > most + 1e-9) throw bad(`stake limit is ${most.toFixed(2)} (5% of bankroll, max ${own.max_stake.toFixed(0)})`);
  if (lostToday(p) + stake > own.daily_loss + 1e-9)
    throw bad(`daily loss limit of ${own.daily_loss.toFixed(0)} credits reached. It resets over 24 hours`);

  const evs: number[] = [];
  const rows = legs.map((l): Leg => {
    const x = known.get(l.match_id);
    if (!x) throw bad("unknown match");
    const { m, board, model } = x;
    if (mode === "live" && (m.status !== "scheduled" || ms(m.kickoff) <= ms(c.now)))
      throw bad(`${short(c, m.home)} v ${short(c, m.away)} has started; live betting is pregame only`);
    if (mode === "replay") {
      if (m.status !== "final") throw bad("replay mode is for historical matches");
      if (p.revealed.includes(dayKey(m))) throw bad("you already revealed this matchday");
      if (c.latest.some((r) => r[0] === m.id)) throw bad("this result is already on the front page");
      if (p.seen.includes(m.id)) throw bad("you have already seen this result as form on a later match");
    }
    const line = l.line ?? null;
    const market = l.market as keyof Board;
    const q = board[market]?.find((r) => r.selection === l.selection && (line === null || r.line === null || Math.abs(r.line - line) < 1e-9));
    if (!q) throw bad(`no price available for ${l.market} ${l.selection}`);
    if (mode === "live" && q.captured_at) {
      const age = (ms(c.now) - ms(q.captured_at)) / HOUR;
      if (age > c.rules.max_price_age_hours) throw bad(`this price is ${age.toFixed(0)} hours old, refresh prices first`, 409);
    }
    if (l.expected_price && q.price < l.expected_price - 0.005)
      throw bad(`the price moved from ${l.expected_price.toFixed(2)} to ${q.price.toFixed(2)}`, 409);
    const pred = predictionOf(m, model);
    const v = pred && valueRows(pred, { [market]: [q] })[0];
    if (v) evs.push(v.ev);
    return {
      match_id: m.id,
      home: short(c, m.home),
      away: short(c, m.away),
      league: m.league,
      kickoff: m.kickoff,
      market: l.market,
      selection: l.selection,
      line: q.line,
      odds: q.price,
      model_prob: v ? v.model_prob : null,
      market_prob: q.fair_prob,
      result: null,
      score: null,
    };
  });
  const bet: Bet = {
    id: p.next++,
    kind: legs.length === 1 ? "single" : "acca",
    mode,
    stake: round(stake, 2),
    odds: round(rows.reduce((a, l) => a * l.odds, 1), 3),
    status: "open",
    payout: 0,
    model_ev: evs.length === legs.length ? evs.reduce((a, e) => a * (1 + e), 1) - 1 : null,
    model: known.get(legs.at(-1)!.match_id)!.model,
    clv: null,
    placed_at: now(),
    settled_at: null,
    legs: rows,
    request: key,
  };
  p.bankroll = round(p.bankroll - bet.stake, 2);
  p.bets.push(bet);
  save(p);
  return { bet: betJson(bet), bankroll: p.bankroll };
}

function settle(p: Player, b: Bet, matches: Map<number, Match>) {
  const factors = b.legs.map((l) => {
    const m = matches.get(l.match_id)!;
    const [h, a] = m.goals!;
    const out = settleLeg(l.market, l.selection, l.line, l.odds, h, a);
    l.result = out.result;
    l.score = `${h}-${a}`;
    // a bet taken at the close has no later price to be compared with
    const close = m.timing === "open" ? closingProb(m, l.market, l.selection, l.line) : null;
    if (b.legs.length === 1) b.clv = close === null ? null : l.odds * close - 1;
    return out.factor;
  });
  const factor = factors.reduce((x, f) => x * f, 1);
  b.payout = round(b.stake * factor, 2);
  b.status = b.legs.length === 1 ? b.legs[0].result! : factor > 1 ? "won" : Math.abs(factor - 1) < 1e-9 ? "void" : "lost";
  b.settled_at = now();
  p.bankroll = round(p.bankroll + b.payout, 2);
}

/** Reveal one past matchday and settle the replay bets that waited for it. */
export async function kickoff(token: string, league: League, day: string, played: Match[]) {
  if (!played.length) throw bad("no finished matches on that day");
  const matches = new Map<number, Match>();
  for (const b of current(token)?.bets ?? [])
    if (b.status === "open" && b.mode === "replay") for (const l of b.legs) matches.set(l.match_id, await find(l.match_id));
  const p = current(token);
  if (!p) throw bad("create a player first (POST /api/players)", 401);
  const key = `${league}:${day}`;
  if (!p.revealed.includes(key)) p.revealed.push(key);
  const ready = p.bets.filter(
    (b) => b.status === "open" && b.mode === "replay" && b.legs.every((l) => matches.has(l.match_id) && p.revealed.includes(dayKey(l))),
  );
  for (const b of ready) settle(p, b, matches);
  save(p);
  return { revealed: key, settled_bets: ready.map((b) => b.id), bankroll: p.bankroll };
}

// ---------------------------------------------------------------- track record

export async function me(p: Player) {
  const c = await core();
  const stats = (mode: string) => {
    const all = p.bets.filter((b) => b.mode === mode);
    const settled = all.filter((b) => b.status !== "open");
    const staked = sum(settled.map((b) => b.stake));
    const profit = sum(settled.map((b) => b.payout - b.stake));
    const evs = all.flatMap((b) => (b.model_ev === null ? [] : [b.model_ev]));
    const clv = settled.flatMap((b) => (b.clv === null ? [] : [b.clv]));
    return {
      bets: all.length,
      open: all.length - settled.length,
      settled: settled.length,
      staked: round(staked, 2),
      profit: round(profit, 2),
      roi: staked ? profit / staked : null,
      won: settled.filter((b) => b.payout > b.stake).length,
      avg_model_ev: evs.length ? mean(evs) : null,
      clv: clv.length ? { n: clv.length, mean: mean(clv), beat: clv.filter((x) => x > 0).length / clv.length } : null,
    };
  };
  let total = 0;
  return {
    name: p.name,
    bankroll: p.bankroll,
    starting_bankroll: c.rules.starting_bankroll,
    stake_limit: mostPerBet(p, c),
    daily_loss_limit: p.limits.daily_loss,
    break_until: onBreak(p) ? `${p.limits.break_until}Z` : null,
    lost_last_24h: round(lostToday(p), 2),
    live: stats("live"),
    replay: stats("replay"),
    pnl_curve: p.bets
      .filter((b) => b.settled_at)
      .sort((a, b) => (a.settled_at! < b.settled_at! ? -1 : a.settled_at! > b.settled_at! ? 1 : a.id - b.id))
      .map((b) => ({ t: b.settled_at, pnl: round((total += b.payout - b.stake), 2), mode: b.mode })),
  };
}

/** The table of one: there is no server to compare players on. */
export async function leaderboard(p: Player | null, mode: string) {
  if (!p) return [];
  const all = await me(p);
  const s = mode === "live" ? all.live : all.replay;
  if (!s.settled) return [];
  return [{ name: p.name, bets: s.settled, staked: s.staked, profit: s.profit, roi: s.roi ?? 0, bankroll: round(all.starting_bankroll + s.profit, 2) }];
}
