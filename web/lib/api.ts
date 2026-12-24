export const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
/** Set in the static build: requests are answered in the browser, see demo/server.ts. */
export const DEMO = !!process.env.NEXT_PUBLIC_DEMO;
export const SOURCE = "https://github.com/sibrahimpa1/oddsforge";

export const requestKey = () =>
  typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export type Side = "home" | "draw" | "away";
export const SIDES: Side[] = ["home", "draw", "away"];
export type Team = { id: string; name: string; short: string; conference: string };
export type Probs = Record<Side, number>;
export type Verdict = "value" | "pass" | "caution" | "house";
export type ValueRow = {
  market: "1x2" | "ah" | "ou";
  selection: string;
  line: number | null;
  price: number;
  book: string;
  model_prob: number;
  market_prob: number;
  fair_price: number | null;
  ev: number;
  verdict: Verdict;
};
export type MatchCard = {
  id: number;
  league: "MLS" | "EPL";
  season: string;
  kickoff: string;
  /** Older Premier League results have a date and no time. */
  time_known: boolean;
  day: string;
  status: string;
  open: boolean;
  stage: string;
  knockout: boolean;
  venue: string;
  home: Team;
  away: Team;
  score: { home: number; away: number; home_xg: number | null; away_xg: number | null } | null;
  prediction: { xg_home: number; xg_away: number; p: Probs } | null;
  prices_1x2: Partial<Record<Side, { price: number; book: string }>>;
  /** From the opening price to the close, known once the match is played. */
  moved: Probs | null;
  best_value: ValueRow | null;
};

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
export const NO_CHANGE: Inputs = {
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
export type ScenarioRow = ValueRow & {
  base_prob: number;
  base_ev: number;
  base_verdict: Verdict;
  breakeven: { kind: "gap" | "goals"; home: number; away: number; shift: number } | null;
};
export type Scenario = {
  model: any;
  base: { home: number; away: number; p: Probs };
  market: { home: number; away: number; p: Probs } | null;
  steps: { key: string; home: number; away: number }[];
  rows: ScenarioRow[];
  ignored: string[];
};
export type Saved = { id: number; name: string; inputs: Inputs; result: { home: number; away: number; p: Probs }; blind: boolean };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const KEY = "oddsforge_token";
export function token(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function saveToken(t: string | null) {
  try {
    if (t) window.localStorage.setItem(KEY, t);
    else window.localStorage.removeItem(KEY);
  } catch {}
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const t = token();
  let res: Response;
  try {
    // the unused side of this is dropped at build time
    const ask = process.env.NEXT_PUBLIC_DEMO ? (await import("@/demo/server")).respond : (p: string, i: RequestInit) => fetch(`${API}${p}`, i);
    res = await ask(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(t ? { "X-Player-Token": t } : {}),
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, DEMO ? "The data did not load" : "The server does not answer");
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const d = (await res.json()).detail;
      if (typeof d === "string") msg = d;
      else if (Array.isArray(d) && d[0]?.msg) msg = d[0].msg;
    } catch {}
    throw new ApiError(res.status, msg[0].toUpperCase() + msg.slice(1));
  }
  return res.status === 204 ? (undefined as T) : res.json();
}
export const post = <T = any>(path: string, body: unknown = {}, init?: RequestInit) =>
  api<T>(path, { method: "POST", body: JSON.stringify(body), ...init });

/** GitHub Pages can't serve a page per match number, so the static build has one page and a query. */
export const matchHref = (id: number) => (DEMO ? `/match?id=${id}` : `/match/${id}`);
/** The path without the slash a static host adds. */
export const plainPath = (path: string) => path.replace(/(.)\/$/, "$1");

const minus = (s: string) => s.replace("-", "\u2212");
export const pct = (x: number | null | undefined, d = 0) => (x == null ? "–" : minus(`${(x * 100).toFixed(d)}%`));
export const signed = (x: number | null | undefined, d = 1) => {
  if (x == null) return "–";
  const t = (x * 100).toFixed(d);
  return minus(`${Number(t) > 0 ? "+" : ""}${Number(t) === 0 ? (0).toFixed(d) : t}%`);
};
export const delta = (x: number, d = 2) => {
  const t = x.toFixed(d);
  return minus(`${Number(t) > 0 ? "+" : ""}${Number(t) === 0 ? (0).toFixed(d) : t}`);
};
export const money = (x: number | null | undefined) =>
  x == null ? "–" : minus(x.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const whole = (x: number) => x.toLocaleString("en-GB");

export function pick(market: string, selection: string, line: number | null, home = "Home", away = "Away") {
  if (market === "1x2") return selection === "home" ? home : selection === "away" ? away : "Draw";
  if (market === "ah") {
    const l = selection === "home" ? (line ?? 0) : -(line ?? 0);
    return `${selection === "home" ? home : away} ${l === 0 ? "0" : delta(l, Number.isInteger(l * 2) ? 1 : 2)}`;
  }
  return `${selection === "over" ? "Over" : "Under"} ${line}`;
}

const fmt = (o: Intl.DateTimeFormatOptions) => (iso: string) => new Date(iso).toLocaleString("en-GB", o);
export const time = fmt({ hour: "2-digit", minute: "2-digit" });
export const dayLabel = fmt({ weekday: "short", day: "numeric", month: "short" });
export const dateTime = fmt({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const calendarDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export const kickoff = (m: MatchCard) => (m.time_known ? dateTime(m.kickoff) : calendarDay(m.day));

export function stage(s: string) {
  if (!s || /^regular.season$/.test(s)) return "";
  const t = s.replace(/-+/g, " ").replace(/^(eastern|western) conference playoffs /, (_, c) => `${c} playoffs, `);
  return t[0].toUpperCase() + t.slice(1);
}
export const bookName = (b: string) =>
  ({ house: "house price", bet365: "Bet365", pinnacle: "Pinnacle", avg: "market average", best: "best price" })[b] ?? b;
