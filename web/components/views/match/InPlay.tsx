"use client";

import { useEffect, useState } from "react";
import { pct, Probs } from "@/lib/api";
import { Legend } from "../../Plot";
import Icon from "../../Icon";
import { Chip, Edge, ProbBar, Range, SIDE_COLOR, State, useApi } from "../../ui";
import WinChart, { Timeline } from "../../WinChart";
import type { Detail } from "../Match";

type Live = {
  minute: number;
  p: Probs;
  pregame: Probs;
  next_goal: { home: number; none: number; away: number };
  totals: { line: number; over_prob: number; over_fair: number; under_fair: number }[];
  timeline: Timeline | null;
};
const fair = (p: number) => (p > 0.005 ? (1 / p).toFixed(2) : "–");

function Count({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <span className="flex items-center gap-1">
        <button className="btn sm icon" aria-label={`${label}, one less`} disabled={value === 0} onClick={() => onChange(value - 1)}>
          <Icon name="minus" size={15} />
        </button>
        <output className="w-7 text-center font-semibold" aria-label={label}>
          {value}
        </output>
        <button className="btn sm icon" aria-label={`${label}, one more`} disabled={value === max} onClick={() => onChange(value + 1)}>
          <Icon name="plus" size={15} />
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

  const name = { home: m.home.short, draw: "Draw", none: "No more goals", away: m.away.short };
  return (
    <div className="workbench">
      <div className="grid min-w-0 gap-5">
        {!d && <State load={load} what="in-play prices" height={360} />}
        {d && load.err && <State load={load} what="in-play prices" />}
        {d && tl && (
          <section className="card">
            <div className="card-head">
              <Chip icon="activity">Win chance</Chip>
              <div className="end">
                <Legend
                  items={[
                    [m.home.short, SIDE_COLOR.home],
                    ["Draw", SIDE_COLOR.draw],
                    [m.away.short, SIDE_COLOR.away],
                  ]}
                />
              </div>
            </div>
            <WinChart tl={tl} home={m.home} away={m.away} at={t} height={280} />
            <ul className="mt-3 flex flex-wrap gap-2">
              {tl.events.map((e, i) => (
                <li key={i}>
                  <button className="btn sm" aria-label={`Go to minute ${e.minute}, ${e.who || m[e.side].short}`} onClick={() => (setFollow(true), setT(e.minute))}>
                    <i className="dot" style={{ background: e.kind === "red" ? "var(--color-bad)" : SIDE_COLOR[e.side] }} />
                    {e.minute}&apos; {e.who || m[e.side].short}
                    {e.kind === "red" && ", red card"}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {d && (
          <>
            <section className="card flush fold">
              <div className="card-head">
                <Chip icon="matches">Final result</Chip>
                <span className="end text-[13px] text-muted">
                  Minute {t}, {g.home} : {g.away}
                </span>
              </div>
              <div className="border-b border-line px-6 py-4">
                <ProbBar p={d.p} names={[m.home.short, m.away.short]} />
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Result</th>
                    <th className="num">Before</th>
                    <th className="num wide-only">Change</th>
                    <th className="num">Now</th>
                    <th className="num">Fair price</th>
                  </tr>
                </thead>
                <tbody>
                  {(["home", "draw", "away"] as const).map((s) => {
                    const pts = Math.round((d.p[s] - d.pregame[s]) * 100);
                    return (
                      <tr key={s}>
                        <td className="font-medium">{name[s]}</td>
                        <td className="num text-muted">{pct(d.pregame[s])}</td>
                        <td className="num wide-only">
                          <Edge v={pts}>{Math.abs(pts)} pts</Edge>
                        </td>
                        <td className="num font-semibold">{pct(d.p[s])}</td>
                        <td className="num">{fair(d.p[s])}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <div className="grid gap-5 xl:grid-cols-2">
              <section className="card flush fold">
                <div className="card-head">
                  <Chip icon="target">Next goal</Chip>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th className="num">Now</th>
                      <th className="num">Fair price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(["home", "none", "away"] as const).map((s) => (
                      <tr key={s}>
                        <td className="font-medium">{name[s]}</td>
                        <td className="num font-semibold">{pct(d.next_goal[s])}</td>
                        <td className="num">{fair(d.next_goal[s])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              {d.totals.length > 0 && (
                <section className="card flush fold">
                  <div className="card-head">
                    <Chip icon="layers">Total goals</Chip>
                  </div>
                  <table>
                    <thead>
                      <tr>
                        <th>Line</th>
                        <th className="num">Over</th>
                        <th className="num">Fair over</th>
                        <th className="num">Fair under</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.totals.map((x) => (
                        <tr key={x.line}>
                          <td className="font-medium">{x.line}</td>
                          <td className="num font-semibold">{pct(x.over_prob)}</td>
                          <td className="num">{fair(x.over_prob)}</td>
                          <td className="num">{fair(1 - x.over_prob)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
            </div>
          </>
        )}
      </div>
      <section className="card grid content-start gap-4 max-[999px]:order-first" aria-label="Match state">
        <Chip icon="clock">Match state</Chip>
        <Range label="Minute" min={0} max={90} value={t} text={String(t)} onChange={setT} />
        {(["home", "away"] as const).map((s) => (
          <Count key={s} label={`${m[s].short} goals`} value={g[s]} max={9} onChange={(v) => byHand(() => setG({ ...g, [s]: v }))()} />
        ))}
        {(["home", "away"] as const).map((s) => (
          <Count key={s} label={`${m[s].short} red cards`} value={red[s]} max={3} onChange={(v) => byHand(() => setRed({ ...red, [s]: v }))()} />
        ))}
        {tl && !follow && (
          <button className="btn" onClick={() => setFollow(true)}>
            Follow the real match
          </button>
        )}
      </section>
    </div>
  );
}
