"use client";

import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { pct } from "@/lib/api";
import { AXIS, TIP } from "../../chart";
import { ProbBar, Range, SIDE_COLOR, State, useApi } from "../../ui";
import type { Detail } from "../Match";

type Event = { minute: number; side: "home" | "away"; kind: "goal" | "red"; clock: string; who: string };
type Live = {
  minute: number;
  p: Record<"home" | "draw" | "away", number>;
  pregame: Record<"home" | "draw" | "away", number>;
  next_goal: { home: number; none: number; away: number };
  totals: { line: number; over_prob: number; over_fair: number; under_fair: number }[];
  timeline: { events: Event[]; path: { minute: number; home: number; draw: number; away: number }[] } | null;
};
const fair = (p: number) => (p > 0.005 ? (1 / p).toFixed(2) : "–");

function Count({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <span className="flex items-center gap-1">
        <button className="btn w-9 px-0" aria-label={`${label}, one less`} disabled={value === 0} onClick={() => onChange(value - 1)}>
          &minus;
        </button>
        <output className="w-7 text-center font-semibold" aria-label={label}>
          {value}
        </output>
        <button className="btn w-9 px-0" aria-label={`${label}, one more`} disabled={value === max} onClick={() => onChange(value + 1)}>
          +
        </button>
      </span>
    </div>
  );
}

export default function InPlay({ m }: { m: Detail }) {
  const [t, setT] = useState(0);
  const [g, setG] = useState({ home: 0, away: 0 });
  const [red, setRed] = useState({ home: 0, away: 0 });
  const [follow, setFollow] = useState(true);
  const load = useApi<Live>(
    `/api/matches/${m.id}/inplay?minute=${t}&home=${g.home}&away=${g.away}&red_home=${red.home}&red_away=${red.away}`,
  );
  const d = load.data;
  const tl = d?.timeline;
  // on a finished match the slider replays what happened, until the score is changed by hand
  useEffect(() => {
    if (!tl || !follow) return;
    const n = (kind: string, side: string) => tl.events.filter((e) => e.minute <= t && e.kind === kind && e.side === side).length;
    const [a, b, c, e] = [n("goal", "home"), n("goal", "away"), n("red", "home"), n("red", "away")];
    if (a !== g.home || b !== g.away) setG({ home: a, away: b });
    if (c !== red.home || e !== red.away) setRed({ home: c, away: e });
  }, [t, tl, follow, g, red]);
  const byHand = (f: () => void) => () => {
    setFollow(false);
    f();
  };

  return (
    <div className="workbench">
      <section className="side-panel grid content-start gap-4" aria-label="Match state">
        <Range label="Minute" min={0} max={90} value={t} text={String(t)} onChange={setT} />
        {(["home", "away"] as const).map((s) => (
          <Count key={s} label={`${m[s].short} goals`} value={g[s]} max={9} onChange={(v) => byHand(() => setG({ ...g, [s]: v }))()} />
        ))}
        {(["home", "away"] as const).map((s) => (
          <Count
            key={s}
            label={`${m[s].short} red cards`}
            value={red[s]}
            max={3}
            onChange={(v) => byHand(() => setRed({ ...red, [s]: v }))()}
          />
        ))}
        {tl && !follow && (
          <button className="btn" onClick={() => setFollow(true)}>
            Follow the real match
          </button>
        )}
      </section>
      <div className="min-w-0">
        <State load={load} what="in-play prices" />
        {d && (
          <div className="grid gap-8">
            {tl && (
              <figure>
                <figcaption className="mb-2 flex flex-wrap gap-x-5 text-[14px]">
                  <span>
                    <i className="key" style={{ background: SIDE_COLOR.home }} />
                    {m.home.short}
                  </span>
                  <span>
                    <i className="key" style={{ background: SIDE_COLOR.draw }} />
                    Draw
                  </span>
                  <span>
                    <i className="key" style={{ background: SIDE_COLOR.away }} />
                    {m.away.short}
                  </span>
                </figcaption>
                <div className="h-64">
                  <ResponsiveContainer>
                    <LineChart data={tl.path} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                      <CartesianGrid stroke="var(--color-seat)" vertical={false} />
                      <XAxis dataKey="minute" type="number" domain={[0, 90]} ticks={[0, 15, 30, 45, 60, 75, 90]} {...AXIS} />
                      <YAxis domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tickFormatter={(v) => pct(v)} {...AXIS} />
                      <Tooltip {...TIP} formatter={(v: number) => pct(v)} labelFormatter={(v) => `Minute ${v}`} />
                      {tl.events
                        .filter((e) => e.kind === "goal")
                        .map((e, i) => (
                          <ReferenceLine key={i} x={e.minute} stroke={SIDE_COLOR[e.side]} strokeDasharray="2 4" />
                        ))}
                      <ReferenceLine x={t} stroke="var(--color-ink)" />
                      {(["home", "draw", "away"] as const).map((s) => (
                        <Line
                          key={s}
                          type="stepAfter"
                          name={s === "draw" ? "Draw" : m[s].short}
                          dataKey={s}
                          stroke={SIDE_COLOR[s]}
                          strokeWidth={2}
                          dot={false}
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
                  {tl.events.map((e, i) => (
                    <li key={i}>
                      <button className="link" onClick={() => (setFollow(true), setT(e.minute))}>
                        {e.minute} min
                      </button>{" "}
                      {e.who || m[e.side].short}
                      {e.kind === "red" && ", red card"} <span className="soft">{m[e.side].short}</span>
                    </li>
                  ))}
                </ul>
              </figure>
            )}
            <div className="max-w-xl">
              <h2 className="mb-2">
                Minute {t}, {g.home} : {g.away}
              </h2>
              <ProbBar p={d.p} names={[m.home.short, m.away.short]} />
            </div>
            <div className="grid gap-x-12 gap-y-6 md:grid-cols-2">
              <table>
                <thead>
                  <tr>
                    <th>Final result</th>
                    <th className="num">Before</th>
                    <th className="num">Now</th>
                    <th className="num">Fair price</th>
                  </tr>
                </thead>
                <tbody>
                  {(["home", "draw", "away"] as const).map((s) => (
                    <tr key={s}>
                      <td>{s === "draw" ? "Draw" : m[s].short}</td>
                      <td className="num soft">{pct(d.pregame[s])}</td>
                      <td className="num font-semibold">{pct(d.p[s])}</td>
                      <td className="num">{fair(d.p[s])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table>
                <thead>
                  <tr>
                    <th>Next goal</th>
                    <th className="num">Now</th>
                    <th className="num">Fair price</th>
                  </tr>
                </thead>
                <tbody>
                  {(["home", "none", "away"] as const).map((s) => (
                    <tr key={s}>
                      <td>{s === "none" ? "No more goals" : m[s].short}</td>
                      <td className="num font-semibold">{pct(d.next_goal[s])}</td>
                      <td className="num">{fair(d.next_goal[s])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {d.totals.length > 0 && (
                <table>
                  <thead>
                    <tr>
                      <th>Total goals</th>
                      <th className="num">Over</th>
                      <th className="num">Fair over</th>
                      <th className="num">Fair under</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.totals.map((x) => (
                      <tr key={x.line}>
                        <td>{x.line}</td>
                        <td className="num font-semibold">{pct(x.over_prob)}</td>
                        <td className="num">{fair(x.over_prob)}</td>
                        <td className="num">{fair(1 - x.over_prob)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
