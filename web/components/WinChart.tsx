"use client";

import { pct, Side, Team } from "@/lib/api";
import Plot from "./Plot";
import { SIDE_COLOR } from "./ui";

export type Timeline = {
  events: { minute: number; side: "home" | "away"; kind: "goal" | "red"; clock: string; who: string }[];
  path: { minute: number; home: number; draw: number; away: number }[];
};

/** How each result's chance moved through a finished match, with its goals. */
export default function WinChart({ tl, home, away, at, height }: { tl: Timeline; home: Team; away: Team; at?: number; height?: number }) {
  const score = { home: 0, away: 0 };
  const goals = tl.events.filter((e) => e.kind === "goal").map((e) => (score[e.side]++, { x: e.minute, side: e.side, text: `${score.home}:${score.away}` }));
  const name = { home: home.short, draw: "Draw", away: away.short };
  return (
    <Plot
      label={`Win chances through ${home.short} v ${away.short}`}
      height={height}
      x={[0, 90]}
      y={[0, 1]}
      xTicks={[0, 15, 30, 45, 60, 75, 90]}
      yTicks={[0, 0.25, 0.5, 0.75, 1]}
      fx={(v) => `${v}'`}
      fy={(v) => pct(v)}
      at={at}
      layers={(["home", "draw", "away"] as Side[]).map((s) => ({ name: name[s], color: SIDE_COLOR[s], fill: s !== "draw", points: tl.path.map((p) => [p.minute, p[s]]) }))}
      // two goals in quick succession share one label
      marks={goals.map((g, i) => ({ x: g.x, color: SIDE_COLOR[g.side], text: goals[i + 1] && goals[i + 1].x - g.x < 7 ? undefined : g.text }))}
      tipTitle={(v) => `Minute ${v}`}
    />
  );
}
