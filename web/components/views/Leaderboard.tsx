"use client";

import { useState } from "react";
import { delta, money, signed } from "@/lib/api";
import Account from "../Account";
import { useApp } from "../Providers";
import { Seg, State, useApi } from "../ui";

type Row = { name: string; bets: number; staked: number; profit: number; roi: number | null; bankroll: number };

export default function Leaderboard() {
  const { me } = useApp();
  const [mode, setMode] = useState<"live" | "replay">("live");
  const load = useApi<Row[]>(`/api/leaderboard?mode=${mode}`);
  return (
    <Account title="Leaderboard">
      <Seg
        label="Bets"
        value={mode}
        onChange={setMode}
        options={[
          ["live", "Upcoming"],
          ["replay", "Replay"],
        ]}
      />
      <State load={load} what="the leaderboard" />
      {load.data &&
        (load.data.length ? (
          <table className="mt-4">
            <thead>
              <tr>
                <th>Player</th>
                <th className="num">Bets</th>
                <th className="num wide-only">Staked</th>
                <th className="num">Profit</th>
                <th className="num">Return</th>
              </tr>
            </thead>
            <tbody>
              {load.data.map((r, i) => (
                <tr key={r.name}>
                  <td className={r.name === me?.name ? "font-semibold text-lamp" : ""}>
                    <span className="soft inline-block w-7 font-normal">{i + 1}</span>
                    {r.name}
                  </td>
                  <td className="num">{r.bets}</td>
                  <td className="num wide-only">{money(r.staked)}</td>
                  <td className="num font-semibold">{delta(r.profit)}</td>
                  <td className="num">{signed(r.roi)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="soft py-6">No settled bets here yet.</p>
        ))}
    </Account>
  );
}
