/** Answers the requests of lib/api.ts in the browser, in the shapes of backend/oddsforge/api.py. */

import { core, file, type League, localDay, season, upcoming } from "./data.ts";
import * as engine from "./engine.ts";
import { Refused } from "./engine.ts";
import { compare, gates, valid } from "./lab.ts";
import { luck } from "./luck.ts";
import * as player from "./player.ts";
import { staking } from "./staking.ts";

type Ask = { q: URLSearchParams; body: any; token: string | null; key: string | null; me: player.Player | null };
type Handler = (a: Ask, ...path: string[]) => Promise<unknown>;

const league = (x: unknown): League => {
  if (x === "MLS" || x === "EPL") return x;
  throw new Refused(422, "league is MLS or EPL");
};
const mine = (a: Ask): player.Player => {
  if (!a.me) throw new Refused(401, "create a player first (POST /api/players)");
  return a.me;
};
const model = (a: Ask, l: League) => player.modelFor(a.me, l);

/** Finished matches of one local day. */
async function matchday(l: League, day: string) {
  const s = (await core()).seasons.find((x) => x.league === l && day >= x.days[0] && day <= x.days[1]);
  return s ? (await season(l, s.season)).filter((m) => localDay(m) === day) : [];
}
const predicted = async (l: League) => {
  const key = (await core()).default_model[l];
  return (m: { past: { models: Record<string, { rows: unknown[] }> } | null; at: number }) => !!m.past?.models[key]?.rows[m.at];
};

const ROUTES: [string, RegExp, Handler][] = [
  [
    "GET",
    /^\/api\/matches\/upcoming$/,
    async (a) => {
      const c = await core();
      const key = await model(a, "MLS");
      return {
        upcoming: await Promise.all((await upcoming()).map((m) => engine.card(m, false, key))),
        recent_results: c.latest.map(([id, kickoff, home, away, h, g]) => ({
          id,
          kickoff: `${kickoff}Z`,
          home: engine.label(c.teams[home]),
          away: engine.label(c.teams[away]),
          score: `${h}-${g}`,
        })),
        prices_from: `${c.snapshot}Z`,
      };
    },
  ],
  ["GET", /^\/api\/replay\/seasons$/, async (a) => (await core()).replay[league(a.q.get("league") ?? "MLS")]],
  [
    "GET",
    /^\/api\/replay\/matchdays$/,
    async (a) => {
      const l = league(a.q.get("league") ?? "MLS");
      const c = await core();
      const s = c.seasons.find((x) => x.league === l && x.season === a.q.get("season"));
      const days = new Map<string, number[]>();
      if (s)
        for (const m of (await season(l, s.season)).filter(await predicted(l)))
          days.set(localDay(m), [...(days.get(localDay(m)) ?? []), m.id]);
      return [...days].map(([day, ids]) => ({
        day,
        matches: ids.length,
        revealed: !!a.me?.revealed.includes(`${l}:${day}`) || ids.every((i) => c.latest.some((r) => r[0] === i)),
      }));
    },
  ],
  [
    "GET",
    /^\/api\/replay\/day$/,
    async (a) => {
      const l = league(a.q.get("league") ?? "MLS");
      const day = a.q.get("day") ?? "";
      const ms = (await matchday(l, day)).filter(await predicted(l));
      const key = await model(a, l);
      const known = await Promise.all(ms.map((m) => player.revealed(a.me, m)));
      return {
        league: l,
        day,
        revealed: !!a.me?.revealed.includes(`${l}:${day}`) || (ms.length > 0 && known.every(Boolean)),
        price: ms[0]?.timing ?? null,
        matches: await Promise.all(ms.map((m, i) => engine.card(m, known[i], key))),
      };
    },
  ],
  [
    "POST",
    /^\/api\/replay\/kickoff$/,
    async (a) => player.kickoff(mine(a).token, league(a.body.league), a.body.day, await matchday(league(a.body.league), a.body.day)),
  ],
  [
    "GET",
    /^\/api\/matches\/(\d+)$/,
    async (a, id) => {
      const m = await engine.find(Number(id));
      const reveal = m.mode === "live" || (await player.revealed(a.me, m));
      const absent = (a.q.get("absent") ?? "").split(",").filter(Boolean).slice(0, 22);
      const out = await engine.detail(m, reveal, await model(a, m.league), absent);
      if (a.me) player.markSeen(a.me.token, await engine.shownResults(m));
      return out;
    },
  ],
  [
    "POST",
    /^\/api\/matches\/(\d+)\/analysis$/,
    async (a, id) => {
      const m = await engine.find(Number(id));
      return engine.note(m, await model(a, m.league), a.body.absent ?? []);
    },
  ],
  [
    "POST",
    /^\/api\/matches\/(\d+)\/scenario$/,
    async (a, id) => {
      const m = await engine.find(Number(id));
      return engine.scenario(m, await model(a, m.league), engine.readInputs(a.body));
    },
  ],
  ["GET", /^\/api\/matches\/(\d+)\/scenarios$/, async (a, id) => mine(a).saved.filter((x) => x.match_id === Number(id))],
  [
    "POST",
    /^\/api\/matches\/(\d+)\/scenarios$/,
    async (a, id) => player.saveScenario(mine(a), await engine.find(Number(id)), a.body.name, engine.readInputs(a.body.inputs)),
  ],
  ["DELETE", /^\/api\/scenarios\/(\d+)$/, async (a, id) => player.deleteScenario(mine(a), Number(id))],
  [
    "GET",
    /^\/api\/matches\/(\d+)\/inplay$/,
    async (a, id) => {
      const m = await engine.find(Number(id));
      const n = (k: string, most: number) => {
        const x = Number(a.q.get(k) ?? 0);
        if (!Number.isInteger(x) || x < 0 || x > most) throw new Refused(422, `${k} goes from 0 to ${most}`);
        return x;
      };
      const state = { minute: n("minute", 90), home: n("home", 9), away: n("away", 9), red_home: n("red_home", 3), red_away: n("red_away", 3) };
      return engine.inPlay(m, await model(a, m.league), state, await player.revealed(a.me, m));
    },
  ],
  [
    "GET",
    /^\/api\/lab\/(\w+)$/,
    async (a, x) => {
      const l = league(x);
      const champion = a.q.get("champion") || (await model(a, l));
      const challenger = a.q.get("challenger") || champion;
      await valid(l, champion, challenger);
      const segment = a.q.get("segment") ?? "season";
      if (l === "EPL" && ["travel", "stage"].includes(segment)) throw new Refused(422, "the EPL has no travel or stage segments");
      return compare(l, champion, challenger, { from: a.q.get("season_from"), to: a.q.get("season_to"), segment, only: a.q.get("only") });
    },
  ],
  [
    "GET",
    /^\/api\/lab\/(\w+)\/gates$/,
    async (a, x) => {
      const l = league(x);
      const [champion, challenger] = [await model(a, l), a.q.get("challenger") ?? ""];
      await valid(l, challenger);
      return { champion, challenger, ...(await gates(l, champion, challenger)) };
    },
  ],
  ["GET", /^\/api\/desk\/(\w+)$/, async (a, x) => player.desk(a.me, league(x))],
  ["POST", /^\/api\/desk\/(\w+)\/promote$/, async (a, x) => player.promote(mine(a), league(x), a.body.model)],
  ["POST", /^\/api\/desk\/(\w+)\/rollback$/, async (a, x) => player.rollback(mine(a), league(x))],
  ["POST", /^\/api\/staking$/, async (a) => staking(a.body, await model(a, league(a.body.league ?? "MLS")))],
  ["GET", /^\/api\/limits$/, async (a) => player.limits(mine(a))],
  ["PUT", /^\/api\/limits$/, async (a) => player.setLimits(mine(a), a.body)],
  ["POST", /^\/api\/limits\/break$/, async (a) => player.takeBreak(mine(a), a.body.days)],
  ["GET", /^\/api\/calls$/, async (a) => player.calls(mine(a))],
  ["POST", /^\/api\/players$/, async (a) => player.create(a.body.name)],
  ["GET", /^\/api\/me$/, async (a) => player.me(mine(a))],
  ["GET", /^\/api\/luck$/, async (a) => luck(mine(a).bets)],
  ["GET", /^\/api\/bets$/, async (a) => player.bets(mine(a))],
  ["POST", /^\/api\/bets$/, async (a) => player.placeBet(mine(a).token, a.body, a.key)],
  ["GET", /^\/api\/leaderboard$/, async (a) => player.leaderboard(a.me, a.q.get("mode") ?? "live")],
  ["GET", /^\/api\/ratings$/, async () => file("ratings")],
  ["GET", /^\/api\/backtest$/, async () => file("backtest")],
];

const reply = (status: number, value?: unknown) =>
  new Response(value === undefined ? null : JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

/** Drop-in for fetch: same path, same headers, same answers. A data file that does not load rejects. */
export async function respond(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, "http://demo.localhost");
  const headers = new Headers(init.headers);
  const token = headers.get("X-Player-Token");
  const method = init.method ?? "GET";
  for (const [verb, pattern, handler] of ROUTES) {
    const found = verb === method && url.pathname.match(pattern);
    if (!found) continue;
    try {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const ask = { q: url.searchParams, body, token, key: headers.get("Idempotency-Key"), me: player.current(token) };
      const out = await handler(ask, ...found.slice(1));
      init.signal?.throwIfAborted();
      return out === undefined ? reply(204) : reply(200, out);
    } catch (e) {
      init.signal?.throwIfAborted();
      if (e instanceof Refused) return reply(e.status, { detail: e.message });
      console.error(e);
      throw e;
    }
  }
  return reply(404, { detail: "not found" });
}
