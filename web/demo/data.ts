/** The JSON files written by `oddsforge demo`, loaded when a page first needs them. */

import type { Tree } from "./trees.ts";

export type League = "MLS" | "EPL";
export type Team = { id: string; name: string; short: string; conference: string; altitude_m: number | null };
type Profile = { first_half: number; lead: number; level: number; trail: number };
export type Event = { minute: number; side: "home" | "away"; kind: "goal" | "red"; who: string };

/** id, kickoff, home, away, goals, goals, xG, xG, status, knockout, stage, venue, half-time, half-time, events */
type Row = [
  ...[number, string, string, string, number | null, number | null, number | null, number | null],
  ...[string, number, number, number, number | null, number | null, Event[] | null],
];
/** book, line, prices */
export type Quote = [string, number | null, number, number, number | null];
export type Snapshot = [string, ...Quote, string];

export type Core = {
  now: string;
  snapshot: string;
  seasons: { league: League; season: string; days: [string, string]; ids: [number, number][] }[];
  replay: Record<League, { season: string; matches: number }[]>;
  latest: [number, string, string, string, number, number][];
  teams: Record<string, Team>;
  models: [string, League, string, string][];
  default_model: Record<League, string>;
  holdout_from: Record<League, string>;
  rules: Record<
    "starting_bankroll" | "max_stake_fraction" | "max_stake_abs" | "daily_loss_limit" | "max_acca_legs" | "max_price_age_hours",
    number
  >;
};
type Shared = {
  league: League;
  season: string;
  stages: string[];
  venues: string[];
  trees: Tree[] | null;
  context: (number[] | null)[] | null;
  profile: Profile;
};
export type SeasonFile = Shared & {
  matches: [...Row, "open" | "close", (Quote | null)[], (Quote | null)[]][];
  as_of: (string | null)[];
  models: Record<string, { rho: number; rows: ([number, number, number, number, number] | null)[] }>;
  blend_weight: number;
};
type Ratings = { mu: number; home: number; attack: Record<string, number>; defence: Record<string, number> };
/** id, name, position, minutes, share of minutes, attack, defence, goalkeeping, replacement */
export type Player = [string, string, string, number, number, number, number, number, string];
export type LiveFile = Shared & {
  matches: [...Row, Snapshot[]][];
  as_of: string;
  rho: number;
  ratings: Ratings;
  variants: Record<string, { rho?: number; weight?: number; ratings?: Ratings; calibration?: { a: number; b: number; h: number } }>;
  players: Record<string, Player[]>;
};
export type LabFile = {
  seasons: string[];
  season: number[];
  id: number[];
  kickoff: string[];
  goals: [number, number][];
  knockout: number[];
  km: number[] | null;
  close: ([number, number, number] | null)[];
  rho: Record<string, number[]>;
};
export type PriceFile = Record<"pinnacle" | "avg" | "best" | "after", Record<string, [number, number, number]>>;
export type ResultRow = [number, string, string, string, number, number, number | null, number | null];

type Loader = (name: string) => Promise<unknown>;
let load: Loader = async (name) => {
  const res = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/data/${name}.json?v=${process.env.NEXT_PUBLIC_DEMO}`);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return res.json();
};
const files = new Map<string, Promise<unknown>>();

/** Tests read the files from disk. */
export function readFrom(other: Loader) {
  load = other;
  files.clear();
}

export function file<T>(name: string): Promise<T> {
  let p = files.get(name);
  if (!p) {
    p = load(name);
    files.set(name, p);
    p.catch(() => files.delete(name)); // so "Try again" can
  }
  return p as Promise<T>;
}

export const core = () => file<Core>("core");

/** One match, whichever file it came from. */
export type Match = {
  id: number;
  league: League;
  season: string;
  kickoff: string; // UTC without a zone, as in the database
  home: string;
  away: string;
  goals: [number, number] | null;
  xg: [number | null, number | null];
  status: string;
  knockout: boolean;
  stage: string;
  venue: string;
  half_time: [number, number] | null;
  events: Event[] | null;
  mode: "live" | "replay";
  at: number; // row in its file
  timing: "live" | "open" | "close";
  quotes: Snapshot[]; // live: the latest of every book. replay: one book per market
  close: (Quote | null)[]; // sharp closing price per market
  live: LiveFile | null;
  past: SeasonFile | null;
};
export const MARKETS = ["1x2", "ah", "ou"] as const;

function common(f: LiveFile | SeasonFile, r: Row, at: number) {
  return {
    id: r[0],
    league: f.league,
    season: f.season,
    kickoff: r[1],
    home: r[2],
    away: r[3],
    goals: r[4] === null || r[5] === null ? null : ([r[4], r[5]] as [number, number]),
    xg: [r[6], r[7]] as [number | null, number | null],
    status: r[8],
    knockout: !!r[9],
    stage: f.stages[r[10]],
    venue: f.venues[r[11]],
    half_time: r[12] === null || r[13] === null ? null : ([r[12], r[13]] as [number, number]),
    events: r[14],
    at,
  };
}

export async function upcoming(): Promise<Match[]> {
  const f = await file<LiveFile>("live");
  return f.matches.map((r, at) => ({
    ...common(f, r as unknown as Row, at),
    mode: "live" as const,
    timing: "live" as const,
    quotes: r[15],
    close: [],
    live: f,
    past: null,
  }));
}

export async function season(league: League, name: string): Promise<Match[]> {
  const f = await file<SeasonFile>(`${league}-${name}`);
  return f.matches.map((r, at) => ({
    ...common(f, r as unknown as Row, at),
    mode: "replay" as const,
    timing: r[15],
    quotes: r[16].flatMap((q, k) => (q ? [[MARKETS[k], ...q, ""] as Snapshot] : [])),
    close: r[17],
    live: null,
    past: f,
  }));
}

export async function match(id: number): Promise<Match | undefined> {
  const at = (await core()).seasons.find((s) => s.ids.some(([a, b]) => id >= a && id <= b));
  return (at ? await season(at.league, at.season) : await upcoming()).find((m) => m.id === id);
}

export const results = (league: League) => file<ResultRow[]>(`results-${league}`);

export const ms = (iso: string) => new Date(`${iso}Z`).getTime();

/** US Eastern date for MLS, UK date otherwise. */
export const localDay = (m: { league: League; kickoff: string }) =>
  new Date(ms(m.kickoff) - (m.league === "MLS" ? 5 : 0) * 3600e3).toISOString().slice(0, 10);
