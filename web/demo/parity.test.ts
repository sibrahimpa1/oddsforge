/** The browser port must answer like the API: cases recorded by backend/tests/demo_cases.py. */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Match, readFrom, season, upcoming } from "./data.ts";
import { find, inPlay, marketView, readInputs, scenario } from "./engine.ts";
import { luck } from "./luck.ts";
import { STORE } from "./player.ts";
import { respond } from "./server.ts";

const DATA = process.env.DEMO_DATA ?? join(import.meta.dirname, "../.demo"); // left there by npm run demo
const CASES = process.env.DEMO_CASES!;
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
readFrom(async (name) => read(join(DATA, `${name}.json`)));

const store = new Map<string, string>();
globalThis.window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
} as unknown as typeof window;
process.env.NEXT_PUBLIC_DATA = "test";

type Case = { kind?: "scenario"; method: string; path: string; body: any; key: string | null; status: number; out: any; id: number; model: string; args: any };
const cases: Case[] = read(CASES);

/** Values that belong to the clock, the database or the server's random numbers. */
const OWN = new Set(["token", "id", "at", "placed_at", "settled_at", "t", "settled_bets", "break_until"]);
/** Rounded for display, so a value on the edge may land one step away. */
const STEP: Record<string, number> = {
  matrix: 1.01e-5,
  path: 1.01e-4,
  accuracy: 1e-3, // even prices have two favourites, and the last bit picks one
};
const byKey = (x: any) => `${x.market}${x.selection}${x.line}`;

function same(got: any, want: any, at: string, slack = 0): void {
  if (typeof want === "number" && typeof got === "number") {
    assert.ok(Math.abs(got - want) <= slack + 2e-7 * Math.max(1, Math.abs(want)), `${at}: ${got}, the API says ${want}`);
  } else if (Array.isArray(want)) {
    assert.equal(got?.length, want.length, `${at}: length`);
    // rows with the same expected return may swap places, so prices are matched by what they price
    const rows = want.length > 0 && want[0]?.ev !== undefined && want[0]?.market !== undefined;
    const [g, w] = rows ? [got, want].map((x) => [...x].sort((a, b) => (byKey(a) < byKey(b) ? -1 : 1))) : [got, want];
    w.forEach((x: any, i: number) => same(g[i], x, `${at}[${i}]`, slack));
    if (rows) for (let i = 1; i < got.length; i++) assert.ok(got[i].ev <= got[i - 1].ev, `${at}: order`);
  } else if (want && typeof want === "object") {
    assert.deepEqual(Object.keys(got ?? {}).sort(), Object.keys(want).sort(), `${at}: keys`);
    for (const k of Object.keys(want))
      if (!OWN.has(k) || (k === "id" && at.startsWith("GET /api/") && !/\/(scenarios|bets)/.test(at))) same(got[k], want[k], `${at}.${k}`, STEP[k] ?? slack);
      else assert.equal(got[k] === null, want[k] === null, `${at}.${k}`);
  } else assert.equal(got, want, at);
}

test("what-ifs on every model", async () => {
  let n = 0;
  for (const c of cases.filter((c) => c.kind === "scenario")) {
    const got = JSON.parse(JSON.stringify(await scenario(await find(c.id), c.model, readInputs(c.args))));
    same(got, c.out, `match ${c.id} ${c.model} ${JSON.stringify(c.args)}`);
    n++;
  }
  assert.ok(n > 200);
});

test("requests and one player's whole session", async () => {
  let token: string | null = null;
  const wrong: string[] = [];
  const ids = new Map<string, string>(); // what-if numbers of the API to ours
  for (const c of cases.filter((c) => !c.kind)) {
    const path = c.path.replace(/scenarios\/(\d+)$/, (_, id) => `scenarios/${ids.get(id) ?? id}`);
    const headers: Record<string, string> = { ...(token ? { "X-Player-Token": token } : {}), ...(c.key ? { "Idempotency-Key": c.key } : {}) };
    const res = await respond(path, { method: c.method, headers, body: c.body ? JSON.stringify(c.body) : undefined });
    const at = `${c.method} ${c.path} ${JSON.stringify(c.body)}`;
    const got = res.status === 204 ? null : await res.json();
    assert.equal(res.status, c.status, `${at}: ${JSON.stringify(got)?.slice(0, 300)}`);
    if (c.status === 422) continue; // both refuse, the API with its schema's own words
    if (c.path.endsWith("/players")) token = got.token;
    if (c.path.endsWith("/scenarios") && c.method === "POST" && got.id) ids.set(String(c.out.id), String(got.id));
    if (got?.detail?.startsWith("you are on a break")) assert.match(got.detail, /^you are on a break until \d\d \w{3} \d\d:\d\d UTC$/);
    else {
      if (c.path === "/api/backtest") for (const k of ["generated_at", "runtime_seconds"]) delete c.out[k];
      if (c.path.endsWith("/analysis")) delete c.out.facts; // the page shows the text only
      try {
        same(got, c.out, at);
      } catch (e) {
        wrong.push((e as Error).message);
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(store.get(STORE)!.length > 1000);
});

test("every bundled price reads as goals, and in-play starts at the pregame price", async () => {
  const past = readdirSync(DATA).flatMap((f) => f.match(/^(MLS|EPL)-(\d.*)\.json$/)?.slice(1, 3) ?? []);
  const all: Match[] = await upcoming();
  for (let i = 0; i < past.length; i += 2) all.push(...(await season(past[i] as "MLS" | "EPL", past[i + 1])));
  assert.ok(all.length > 10_000);
  for (const m of all) {
    const rhos = m.past ? new Set(Object.values(m.past.models).map((x) => x.rho)) : [m.live!.rho, m.live!.variants.mls_cal.rho!];
    for (const rho of rhos) {
      const v = marketView(m, rho);
      assert.ok(!v || (v.home > 0 && v.home < 9.1 && v.away > 0 && v.away < 9.1), `match ${m.id}`);
    }
  }
  const m = all[0];
  const x = inPlay(m, "mls_v1", { minute: 0, home: 0, away: 0, red_home: 0, red_away: 0 }, false);
  assert.ok(Math.abs(x.p.home - x.pregame.home) < 1e-9);
});

// ---------------------------------------------------------------- one browser, several requests at once

const body = async (r: Response) => ({ status: r.status, out: r.status === 204 ? null : await r.json() });
const ask = async (token: string | null, method: string, path: string, data?: unknown, key?: string) =>
  body(await respond(path, { method, headers: { ...(token && { "X-Player-Token": token }), ...(key && { "Idempotency-Key": key }) }, body: data ? JSON.stringify(data) : undefined }));
const player = async (name = "Ana") => (await ask(null, "POST", "/api/players", { name })).out.token as string;
const liveBet = async (stake = 5) => {
  const m = (await ask(null, "GET", "/api/matches/upcoming")).out.upcoming[0];
  return { legs: [{ match_id: m.id, market: "1x2", selection: "home" }], stake, mode: "live" };
};

test("a bet placed while a model is promoted or a what-if is saved is kept", async () => {
  const bet = await liveBet();
  const id = bet.legs[0].match_id;
  for (const other of [
    (t: string) => ask(t, "POST", "/api/desk/MLS/promote", { model: "mls_blend" }),
    (t: string) => ask(t, "POST", `/api/matches/${id}/scenarios`, { name: "Mine", inputs: {} }),
    (t: string) => ask(t, "PUT", "/api/limits", { daily_loss: 200, max_stake: 50 }),
    (t: string) => ask(t, "POST", "/api/limits/break", { days: 1 }),
  ]) {
    // the files load at their own pace, so try the two in both orders
    for (const files of ["cold", "warm"]) {
      if (files === "cold") readFrom(async (name) => (await new Promise((r) => setTimeout(r, name.startsWith("lab") ? 60 : 1)), read(join(DATA, `${name}.json`))));
      const t = await player();
      const [a, b] = await Promise.all([other(t), ask(t, "POST", "/api/bets", bet)]);
      assert.equal(a.status, 200, JSON.stringify(a.out));
      if (b.status !== 200) continue; // the break came first
      assert.equal((await ask(t, "GET", "/api/bets")).out.length, 1, `${other} ${files}`);
      assert.equal((await ask(t, "GET", "/api/me")).out.bankroll, 995);
    }
  }
});

test("a request key belongs to one bet", async () => {
  const t = await player();
  assert.equal((await ask(t, "POST", "/api/bets", await liveBet(5), "slip-0001")).status, 200);
  assert.equal((await ask(t, "POST", "/api/bets", await liveBet(5), "slip-0001")).status, 200);
  assert.equal((await ask(t, "POST", "/api/bets", await liveBet(6), "slip-0001")).status, 409);
  assert.equal((await ask(t, "GET", "/api/bets")).out.length, 1);
});

test("results shown on an upcoming match can't be bet in replay", async () => {
  const t = await player();
  const id = (await liveBet()).legs[0].match_id;
  await ask(t, "GET", `/api/matches/${id}`);
  const seen: number[] = JSON.parse(store.get(STORE)!).seen;
  assert.ok(seen.length >= 5);
  const r = await ask(t, "POST", "/api/bets", { legs: [{ match_id: seen[0], market: "1x2", selection: "home" }], stake: 5, mode: "replay" });
  assert.equal(r.status, 400);
});

test("names keep their letters, and the last cents of the loss limit can be staked", async () => {
  for (const name of ["हिन्दी", "สมชาย ใจดี", "Đorđe", "山田 太郎"]) {
    const t = await player(name);
    assert.equal((await ask(t, "GET", "/api/me")).out.name, name.normalize("NFKC"));
  }
  assert.equal((await ask(null, "POST", "/api/players", { name: "\u3164\u3164\u115f" })).status, 400);
  const long = (await ask(await player("𠮷".repeat(40)), "GET", "/api/me")).out.name;
  assert.equal(long, "𠮷".repeat(32));
  const t = await player();
  await ask(t, "PUT", "/api/limits", { daily_loss: 0.3, max_stake: 100 });
  for (let i = 0; i < 3; i++) assert.equal((await ask(t, "POST", "/api/bets", await liveBet(0.1))).status, 200);
});

test("the luck check on hundreds of large bets still adds up", () => {
  const bets = Array.from({ length: 300 }, (_, i) => ({
    stake: 45.55,
    status: i % 3 ? "lost" : "won",
    payout: i % 3 ? 0 : 136.65,
    model_ev: 0.02,
    legs: [{ odds: 3, result: "x", market_prob: 0.32 }],
  }));
  const out = luck(bets);
  assert.ok(out.bars && Math.abs(out.bars.reduce((a, b) => a + b.p, 0) - 0.99) < 0.011);
  assert.ok(Math.abs(out.expected! - 300 * 45.55 * -0.04) < 1e-6 && out.as_good! > 0.2 && out.as_good! < 0.4);
});
