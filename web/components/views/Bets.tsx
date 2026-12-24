"use client";

import Link from "next/link";
import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { delta, money, pct, pick, signed, matchHref } from "@/lib/api";
import Account from "../Account";
import { AXIS, TIP } from "../chart";
import { ModeStats, useApp } from "../Providers";
import { Seg, State, useApi } from "../ui";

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
const STATUS: Record<string, string> = { open: "Open", won: "Won", lost: "Lost", void: "Refunded", half_won: "Half won", half_lost: "Half lost", push: "Refunded" };

function Stats({ live, replay }: { live: ModeStats; replay: ModeStats }) {
  const row = (label: string, f: (s: ModeStats) => string) => (
    <tr>
      <td>{label}</td>
      <td className="num">{f(live)}</td>
      <td className="num">{f(replay)}</td>
    </tr>
  );
  return (
    <table>
      <thead>
        <tr>
          <th>Record</th>
          <th className="num">Upcoming</th>
          <th className="num">Replay</th>
        </tr>
      </thead>
      <tbody>
        {row("Settled bets", (s) => String(s.settled))}
        {row("Profit", (s) => (s.settled ? delta(s.profit) : "–"))}
        {row("Return", (s) => signed(s.roi))}
        {row("Expected by the model", (s) => signed(s.avg_model_ev))}
        {row("Against the closing line", (s) => (s.clv ? signed(s.clv.mean) : "–"))}
      </tbody>
    </table>
  );
}

export default function Bets() {
  const { me, ready, withPlayer } = useApp();
  const [show, setShow] = useState<"all" | "open" | "settled">("all");
  const bets = useApi<Bet[]>(me ? "/api/bets" : null, me?.bankroll);
  const calls = useApi<Calls>(me ? "/api/calls" : null, me?.bankroll);
  if (!me)
    return (
      <Account title="My bets">
        {ready && (
          <button className="btn go" onClick={() => withPlayer(() => {})}>
            Get 1,000 fake credits
          </button>
        )}
      </Account>
    );
  const list = (bets.data ?? []).filter((b) => show === "all" || (b.status === "open") === (show === "open"));
  const curve = me.pnl_curve.map((x, i) => ({ i: i + 1, pnl: x.pnl }));
  return (
    <Account title="My bets">
      <State load={bets} what="your bets" />
      {bets.data && !bets.data.length && (
        <p className="mb-8">
          No bets yet.{" "}
          <Link className="link" href="/">
            See upcoming matches
          </Link>{" "}
          or{" "}
          <Link className="link" href="/replay">
            replay a matchday
          </Link>
          .
        </p>
      )}
      {!!bets.data?.length && (
        <>
          <div className="mb-10 grid gap-10 md:grid-cols-2">
            <Stats live={me.live} replay={me.replay} />
            {curve.length > 1 && (
              <figure>
                <figcaption className="small soft mb-2">Profit after each settled bet</figcaption>
                <div className="h-52">
                  <ResponsiveContainer>
                    <LineChart data={[{ i: 0, pnl: 0 }, ...curve]} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
                      <CartesianGrid stroke="var(--color-seat)" vertical={false} />
                      <XAxis dataKey="i" type="number" domain={[0, "dataMax"]} allowDecimals={false} {...AXIS} />
                      <YAxis {...AXIS} />
                      <Tooltip {...TIP} formatter={(v: number) => delta(v)} labelFormatter={(v) => `Bet ${v}`} />
                      <ReferenceLine y={0} stroke="var(--color-draw)" />
                      <Line name="Profit" type="linear" dataKey="pnl" stroke="var(--color-board)" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </figure>
            )}
          </div>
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
          <div className="scroll">
            <table className="mt-4">
              <thead>
                <tr>
                  <th>Bet</th>
                  <th className="num">Stake</th>
                  <th className="num">Price</th>
                  <th className="num wide-only">Closing line</th>
                  <th className="num">Result</th>
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.id}>
                    <td>
                      {b.legs.map((l) => (
                        <div key={l.match_id}>
                          <b className="font-semibold">{pick(l.market, l.selection, l.line, l.home, l.away)}</b>{" "}
                          <Link href={matchHref(l.match_id)} className="soft hover:underline">
                            {l.home} {l.score ? l.score.replace("-", " : ") : "v"} {l.away}
                          </Link>
                        </div>
                      ))}
                      {b.mode === "replay" && <span className="small soft">Replay</span>}
                    </td>
                    <td className="num">{money(b.stake)}</td>
                    <td className="num">{b.odds.toFixed(2)}</td>
                    <td className="num wide-only">{signed(b.clv)}</td>
                    <td className="num">
                      {STATUS[b.status] ?? b.status}
                      {b.profit != null && (
                        <span className={`block font-semibold ${b.profit > 0 ? "text-up" : ""}`}>{delta(b.profit)}</span>
                      )}
                    </td>
                  </tr>
                ))}
                {!list.length && (
                  <tr>
                    <td colSpan={5} className="soft">
                      None
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {calls.data && calls.data.n + calls.data.waiting > 0 && (
        <section className="mt-10">
          <h2 className="mb-2">Your what-ifs against the model</h2>
          {calls.data.n > 0 && calls.data.delta ? (
            <>
              <p className="mb-3">
                Log-loss {calls.data.you!.toFixed(3)} for you, {calls.data.model!.toFixed(3)} for the model over {calls.data.n}{" "}
                {calls.data.n === 1 ? "match" : "matches"}. Lower is better.
              </p>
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
                        <Link href={matchHref(r.match_id)} className="hover:underline">
                          {r.home} {r.score.replace("-", " : ")} {r.away}
                        </Link>
                      </td>
                      <td className="wide-only soft">{r.name}</td>
                      <td className={`num ${r.you < r.model ? "font-semibold text-up" : ""}`}>{r.you.toFixed(3)}</td>
                      <td className="num">{r.model.toFixed(3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="soft">{calls.data.waiting} waiting for a result.</p>
          )}
        </section>
      )}
    </Account>
  );
}
