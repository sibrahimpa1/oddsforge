"use client";

import Link from "next/link";
import { useState } from "react";
import { delta, matchHref, money, pick, signed } from "@/lib/api";
import Account from "../Account";
import LuckCheck, { Luck } from "../LuckCheck";
import Plot from "../Plot";
import { ModeStats, useApp } from "../Providers";
import { Chip, Edge, Empty, Seg, State, useApi } from "../ui";

type Bet = {
  id: number;
  mode: "live" | "replay";
  stake: number;
  odds: number;
  status: string;
  payout: number;
  profit: number | null;
  clv: number | null;
  legs: { match_id: number; home: string; away: string; market: string; selection: string; line: number | null; score: string | null; result: string | null }[];
};
type Calls = {
  n: number;
  waiting: number;
  you?: number;
  model?: number;
  delta?: { delta: number; lo: number; hi: number };
  rows: { match_id: number; home: string; away: string; score: string; name: string; you: number; model: number }[];
};
const STATUS: Record<string, [string, string]> = {
  open: ["Open", "accent"],
  won: ["Won", "good"],
  lost: ["Lost", "bad"],
  void: ["Refunded", ""],
  push: ["Refunded", ""],
  half_won: ["Half won", "good"],
  half_lost: ["Half lost", "bad"],
};

function Stats({ live, replay }: { live: ModeStats; replay: ModeStats }) {
  const row = (label: string, f: (s: ModeStats) => string) => (
    <tr>
      <td>{label}</td>
      <td className="num">{f(live)}</td>
      <td className="num">{f(replay)}</td>
    </tr>
  );
  return (
    <section className="card flush fold">
      <div className="card-head">
        <Chip icon="gauge">Record</Chip>
      </div>
      <table>
        <thead>
          <tr>
            <th>Bets</th>
            <th className="num">Upcoming</th>
            <th className="num">Replay</th>
          </tr>
        </thead>
        <tbody>
          {row("Settled", (s) => String(s.settled))}
          {row("Profit", (s) => (s.settled ? delta(s.profit) : "–"))}
          {row("Return", (s) => signed(s.roi))}
          {row("Expected by the model", (s) => signed(s.avg_model_ev))}
          {row("Against the closing line", (s) => (s.clv ? signed(s.clv.mean) : "–"))}
        </tbody>
      </table>
    </section>
  );
}

function Curve({ points }: { points: [number, number][] }) {
  const ys = points.map((p) => p[1]);
  const [lo, hi] = [Math.min(...ys, 0), Math.max(...ys, 0)];
  const pad = Math.max((hi - lo) * 0.08, 1);
  const last = ys[ys.length - 1];
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="text-[13px] text-muted">Profit by settled bet</div>
          <div className="value">{delta(last)}</div>
        </div>
      </div>
      <Plot
        label="Profit after each settled bet"
        height={210}
        x={[0, points.length - 1]}
        y={[lo - pad, hi + pad]}
        xTicks={points.length < 7 ? points.map((p) => p[0]) : undefined}
        fx={(v) => String(v)}
        fy={(v) => delta(v, 0)}
        base={0}
        layers={[{ name: "Profit", color: "var(--color-home)", fill: true, points }]}
        tipTitle={(v) => (v ? `Bet ${v}` : "Start")}
        tipValue={(q) => delta(q[1])}
      />
    </section>
  );
}

export default function Bets() {
  const { me, ready, withPlayer } = useApp();
  const [show, setShow] = useState<"all" | "open" | "settled">("all");
  const bets = useApi<Bet[]>(me ? "/api/bets" : null, me?.bankroll);
  const calls = useApi<Calls>(me ? "/api/calls" : null, me?.bankroll);
  const luck = useApi<Luck>(me ? "/api/luck" : null, me?.bankroll);
  if (!me)
    return (
      <Account title="My bets">
        {ready && (
          <Empty icon="coins" title="Start with 1,000 fake credits">
            <button className="btn go" onClick={() => withPlayer(() => {})}>
              Pick a name
            </button>
          </Empty>
        )}
      </Account>
    );
  const list = (bets.data ?? []).filter((b) => show === "all" || (b.status === "open") === (show === "open"));
  return (
    <Account title="My bets">
      {!bets.data || bets.err ? <State load={bets} what="your bets" /> : null}
      {bets.data && !bets.data.length && (
        <Empty icon="bets" title="No bets yet">
          <Link className="btn go" href="/">
            Upcoming matches
          </Link>
          <Link className="btn" href="/replay">
            Replay a matchday
          </Link>
        </Empty>
      )}
      {!!bets.data?.length && (
        <>
          <div className={`grid gap-5 ${me.pnl_curve.length ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}>
            {me.pnl_curve.length > 0 && <Curve points={[[0, 0], ...me.pnl_curve.map((c, i): [number, number] => [i + 1, c.pnl])]} />}
            <Stats live={me.live} replay={me.replay} />
          </div>
          {luck.data && <LuckCheck luck={luck.data} />}
          <section className="card flush fold">
            <div className="card-head">
              <Chip icon="bets">Bets</Chip>
              <div className="end">
                <Seg
                  label="Show"
                  value={show}
                  onChange={setShow}
                  options={[
                    ["all", "All"],
                    ["open", "Open"],
                    ["settled", "Settled"],
                  ]}
                />
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Pick</th>
                  <th className="num wide-only">Stake</th>
                  <th className="num wide-only">Price</th>
                  <th className="num wide-only">Against the close</th>
                  <th className="num">Result</th>
                  <th className="num">Profit</th>
                </tr>
              </thead>
              <tbody>
                {list.map((b) => {
                  const [text, tone] = STATUS[b.status] ?? [b.status, ""];
                  return (
                    <tr key={b.id}>
                      <td>
                        <div className="grid gap-2">
                        {b.legs.map((l) => (
                          <div key={l.match_id}>
                            <b>{pick(l.market, l.selection, l.line, l.home, l.away)}</b>
                            <Link href={matchHref(l.match_id)} className="sub hover:underline">
                              {l.home} {l.score ? l.score.replace("-", " : ") : "v"} {l.away}
                              {b.mode === "replay" && ", replay"}
                            </Link>
                          </div>
                        ))}
                        <span className="sub narrow-only">
                          {money(b.stake)} at {b.odds.toFixed(2)}
                        </span>
                        </div>
                      </td>
                      <td className="num wide-only">{money(b.stake)}</td>
                      <td className="num wide-only font-semibold">{b.odds.toFixed(2)}</td>
                      <td className="num wide-only">{b.clv == null ? <span className="text-muted">–</span> : <Edge v={b.clv}>{signed(b.clv)}</Edge>}</td>
                      <td className="num">
                        <span className={`badge ${tone}`}>{text}</span>
                      </td>
                      <td className="num font-semibold">{b.profit == null ? "–" : delta(b.profit)}</td>
                    </tr>
                  );
                })}
                {!list.length && (
                  <tr>
                    <td colSpan={6} className="text-muted">
                      None
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
        </>
      )}
      {calls.data && calls.data.n + calls.data.waiting > 0 && (
        <section className="card flush fold">
          <div className="card-head">
            <Chip icon="sliders">Your what-ifs against the model</Chip>
            {calls.data.n > 0 && calls.data.delta ? (
              <span className={`badge end ${calls.data.you! < calls.data.model! ? "good" : ""}`}>
                Log-loss {calls.data.you!.toFixed(3)}, model {calls.data.model!.toFixed(3)}
              </span>
            ) : (
              <span className="badge end">{calls.data.waiting} waiting for a result</span>
            )}
          </div>
          {calls.data.n > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Match</th>
                  <th className="wide-only">What-if</th>
                  <th className="num">You</th>
                  <th className="num">Model</th>
                </tr>
              </thead>
              <tbody>
                {calls.data.rows.map((r) => (
                  <tr key={r.match_id}>
                    <td>
                      <Link href={matchHref(r.match_id)} className="font-medium hover:underline">
                        {r.home} {r.score.replace("-", " : ")} {r.away}
                      </Link>
                    </td>
                    <td className="wide-only text-muted">{r.name}</td>
                    <td className="num">
                      <span className={`badge ${r.you < r.model ? "good" : ""}`}>{r.you.toFixed(3)}</span>
                    </td>
                    <td className="num">{r.model.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </Account>
  );
}
