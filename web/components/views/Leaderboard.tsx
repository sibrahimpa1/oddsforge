"use client";

import { useState } from "react";
import { delta, money, signed } from "@/lib/api";
import Account from "../Account";
import { useApp } from "../Providers";
import { Chip, Edge, Seg, State, useApi } from "../ui";

type Row = { name: string; bets: number; staked: number; profit: number; roi: number | null; bankroll: number };

export default function Leaderboard() {
  const { me } = useApp();
  const [mode, setMode] = useState<"live" | "replay">("live");
  const load = useApi<Row[]>(`/api/leaderboard?mode=${mode}`);
  const best = Math.max(...(load.data ?? []).map((r) => Math.abs(r.profit)), 1);
  return (
    <Account title="Leaderboard">
      {!load.data || load.err ? <State load={load} what="the leaderboard" /> : null}
      {load.data && (
        <section className="card flush fold">
          <div className="card-head">
            <Chip icon="teams">Players</Chip>
            <div className="end">
              <Seg
                label="Bets"
                value={mode}
                onChange={setMode}
                options={[
                  ["live", "Upcoming"],
                  ["replay", "Replay"],
                ]}
              />
            </div>
          </div>
          {load.data.length ? (
            <table>
              <thead>
                <tr>
                  <th>Player</th>
                  <th className="num wide-only">Staked</th>
                  <th className="num">Return</th>
                  <th className="wide-only w-[28%]">
                    <span className="sr-only">Profit bar</span>
                  </th>
                  <th className="num">Profit</th>
                </tr>
              </thead>
              <tbody>
                {load.data.map((r, i) => (
                  <tr key={r.name}>
                    <td>
                      <span className="flex items-center gap-3">
                        <span className={`grid size-8 flex-none place-items-center rounded-full font-semibold ${i ? "bg-lift" : "bg-soft text-accent"}`}>{i + 1}</span>
                        <span className="min-w-0">
                          <b>{r.name}</b> {r.name === me?.name && <span className="badge accent ml-1">You</span>}
                          <span className="sub">
                            {r.bets} {r.bets === 1 ? "bet" : "bets"}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="num wide-only">{money(r.staked)}</td>
                    <td className="num">{r.roi == null ? "–" : <Edge v={r.roi}>{signed(r.roi)}</Edge>}</td>
                    <td className="wide-only" aria-hidden>
                      <span className="block h-2 rounded-full bg-lift">
                        <i className="block h-full rounded-full" style={{ width: `${(Math.abs(r.profit) / best) * 100}%`, background: r.profit < 0 ? "var(--color-bad)" : "var(--color-home)" }} />
                      </span>
                    </td>
                    <td className="num font-semibold">{delta(r.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="px-6 py-8 text-muted">No settled bets here yet</p>
          )}
        </section>
      )}
    </Account>
  );
}
