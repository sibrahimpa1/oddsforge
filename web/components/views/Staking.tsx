"use client";

import { useEffect, useState } from "react";
import { calendarDay, pct, post, signed, whole } from "@/lib/api";
import Page from "../Page";
import Plot, { Legend, ticks } from "../Plot";
import { useApp } from "../Providers";
import { Chip, Edge, Kpi, Pick, Range, Seg, Switch, useApi } from "../ui";

type Rule = {
  league: "MLS" | "EPL";
  model: string | null;
  market: "1x2" | "ah" | "ou";
  price: "pinnacle" | "avg" | "best";
  min_edge: number;
  staking: "kelly" | "flat";
  size: number;
  stop: number | null;
  horizon: number;
  dd_limit: number;
};
const START: Rule = {
  league: "MLS",
  model: null,
  market: "1x2",
  price: "best",
  min_edge: 0.03,
  staking: "kelly",
  size: 0.25,
  stop: null,
  horizon: 300,
  dd_limit: 0.2,
};
const x = (v: number) => `×${v.toFixed(2)}`;

export default function Staking() {
  const { me, ready } = useApp();
  const [rule, setRule] = useState<Rule>(START);
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [again, setAgain] = useState(0);
  const desk = useApi<{ model: string; models: { key: string; name: string }[] }>(ready ? `/api/desk/${rule.league}` : null, me?.name);
  const set = (v: Partial<Rule>) => setRule((o) => ({ ...o, ...v }));

  useEffect(() => {
    if (!ready) return;
    const c = new AbortController();
    setBusy(true);
    const t = setTimeout(() => {
      post("/api/staking", rule, { signal: c.signal })
        .then((d) => {
          setR(d);
          setErr(null);
          setBusy(false);
        })
        .catch((e) => {
          if (c.signal.aborted) return;
          setErr(e.message);
          setBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [rule, ready, again]);

  const o = r?.outlook;
  const fan = (lo: string, hi: string): [number, number, number][] => o.fan.map((f: any) => [f.bets, f[lo], f[hi]]);
  const curve: [number, number][] = (r?.history?.curve ?? []).map((c: any) => [Date.parse(c.t), c.bank]);
  const years = [...new Set(curve.map(([t]) => new Date(t).getUTCFullYear()))].slice(1);
  const jan = years.filter((_, k) => k % Math.ceil(years.length / 6) === 0).map((v) => Date.UTC(v, 0));
  const zero = r?.enough && r.best_fraction <= 0;
  return (
    <Page title="Staking" sub={o ? `${o.horizon} bets ahead, ${whole(o.paths)} simulated runs` : "\u00a0"}>
      <div className="workbench">
        <div className="grid min-w-0 gap-5" aria-busy={busy}>
          {err && (
            <div role="alert" className="card flex flex-wrap items-center gap-4">
              <span className="min-w-0 flex-1 text-bad">{err}</span>
              <button className="btn" onClick={() => setAgain((n) => n + 1)}>
                Try again
              </button>
            </div>
          )}
          {!r && !err && (
            <div role="status" className="skeleton h-96">
              <span className="sr-only">Running</span>
            </div>
          )}
          {r && !r.enough && (
            <section className="card">
              <h2>
                Only {r.bets} past {r.bets === 1 ? "match fits" : "matches fit"} this rule
              </h2>
              <p className="mt-1 text-muted">Lower the edge to simulate it.</p>
            </section>
          )}
          {r?.enough && (
            <>
              <section className="card hero flex flex-wrap items-center gap-x-8 gap-y-3">
                <div>
                  <div className="text-[13px]">Safe Kelly share</div>
                  <div className="text-[44px] font-semibold leading-none tracking-tight">{pct(Math.max(r.best_fraction, 0))}</div>
                </div>
                <p className="min-w-[220px] flex-1 text-[15px]">
                  {zero
                    ? "No Kelly share makes money with this rule. The right stake is zero."
                    : `Keeps a ${pct(rule.dd_limit)} drop below a 1 in 10 chance.${r.roi_ci95[0] < 0 ? " The profit itself is not proven: it could be luck." : ""}`}
                </p>
              </section>
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                <Kpi label="Median bankroll" value={x(o.median)} />
                <Kpi label={`Drop of ${pct(rule.dd_limit)}`} value={pct(o.over_limit)} color="var(--color-bad)" />
                <Kpi label="Ends below start" value={pct(o.loss)} note={o.stopped != null && `${pct(o.stopped)} hit the stop`} color="var(--color-warn)" />
                <Kpi label="Typical worst drop" value={pct(o.drawdown_median)} note={`1 in 20: ${pct(o.drawdown_p95)}`} color="var(--color-draw)" />
              </div>
              <section className="card">
                <div className="card-head">
                  <Chip icon="trend">Bankroll</Chip>
                  <div className="end">
                    <Legend
                      items={[
                        ["Median", "var(--color-home)"],
                        ["Half of runs", "#8a4a26"],
                        ["9 in 10 runs", "#4a2f25"],
                      ]}
                    />
                  </div>
                </div>
                <Plot
                  label="Simulated bankroll by number of bets"
                  height={290}
                  x={[0, o.horizon]}
                  y={[0, Math.max(...o.fan.map((f: any) => f.p95)) * 1.05]}
                  xTicks={ticks(0, o.horizon)}
                  fx={(v) => String(v)}
                  fy={x}
                  base={1}
                  layers={[
                    { name: "9 in 10 runs", color: "#4a2f25", kind: "band", points: fan("p5", "p95") },
                    { name: "Half of runs", color: "#8a4a26", kind: "band", points: fan("p25", "p75") },
                    { name: "Median", color: "var(--color-home)", width: 3, points: o.fan.map((f: any) => [f.bets, f.p50]) },
                  ]}
                  tipTitle={(v) => `${v} bets`}
                />
              </section>
                <section className="card flush fold">
                  <div className="card-head">
                    <Chip icon="percent">Kelly share</Chip>
                  </div>
                  <table>
                    <thead>
                      <tr>
                        <th>Share</th>
                        <th className="num">Median</th>
                        <th className="num">Drop over {pct(rule.dd_limit)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.sizes
                        .filter((s: any) => [0.05, 0.1, 0.25, 0.5, 1].includes(s.fraction))
                        .map((s: any) => (
                          <tr key={s.fraction}>
                            <td className="font-medium">{pct(s.fraction)}</td>
                            <td className="num">{x(s.median)}</td>
                            <td>
                              <span className="flex items-center justify-end gap-3">
                                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-lift xl:w-64" aria-hidden>
                                  <i className="block h-full rounded-full bg-home" style={{ width: pct(s.risk) }} />
                                </span>
                                <b className="w-10 text-right">{pct(s.risk)}</b>
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </section>
              <section className="card">
                <div className="card-head">
                  <Chip icon="replay">What happened</Chip>
                  <span className="end">
                    <Edge v={r.roi}>{signed(r.roi)} per bet</Edge>
                  </span>
                </div>
                <dl className="mb-5 grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3">
                  {[
                    ["Bets", whole(r.bets)],
                    ["95% interval", `${signed(r.roi_ci95[0])} to ${signed(r.roi_ci95[1])}`],
                    ["Model expected", signed(r.model_ev)],
                    ["Longest losing run", `${r.longest_losing_run} bets`],
                    ...(r.clv ? [["Beat the close", pct(r.clv.beat)]] : []),
                  ].map(([k, v]) => (
                    <div key={k} className="well">
                      <dt className="sub">{k}</dt>
                      <dd className="mt-0.5 font-semibold">{v}</dd>
                    </div>
                  ))}
                </dl>
                {curve.length > 1 && (
                  <Plot
                    label="Bankroll over the past seasons"
                    height={230}
                    x={[curve[0][0], curve[curve.length - 1][0]]}
                    y={[0, Math.max(...curve.map((c) => c[1])) * 1.05]}
                    xTicks={jan}
                    fx={(v) => String(new Date(v).getUTCFullYear())}
                    fy={x}
                    base={1}
                    layers={[{ name: "Bankroll", color: "var(--color-home)", points: curve }]}
                    tipTitle={(v) => calendarDay(new Date(v).toISOString().slice(0, 10))}
                  />
                )}
              </section>
              <section className="card flush fold">
                <div className="card-head">
                  <Chip icon="calendar">Seasons</Chip>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>Season</th>
                      <th className="num">Bets</th>
                      <th className="num">Return per bet</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.seasons.map((s: any) => (
                      <tr key={s.season}>
                        <td className="font-medium">{s.season}</td>
                        <td className="num">{s.bets}</td>
                        <td className="num">{s.roi == null ? "–" : <Edge v={s.roi}>{signed(s.roi)}</Edge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </>
          )}
        </div>
        <section className="card grid content-start gap-5 max-[999px]:order-2" aria-label="Betting rule">
          <Chip icon="sliders">Betting rule</Chip>
          <Seg
            label="League"
            value={rule.league}
            onChange={(league) => set({ league, model: null, market: "1x2" })}
            options={[
              ["MLS", "MLS"],
              ["EPL", "Premier League"],
            ]}
          />
          <Pick label="Model" value={rule.model ?? desk.data?.model ?? ""} onChange={(v) => set({ model: v })}>
            {(desk.data?.models ?? []).map((m) => (
              <option key={m.key} value={m.key}>
                {m.name}
                {m.key === desk.data?.model ? " (in charge)" : ""}
              </option>
            ))}
          </Pick>
          {rule.league === "EPL" && (
            <Pick label="Market" value={rule.market} onChange={(v) => set({ market: v as Rule["market"] })}>
              <option value="1x2">Result</option>
              <option value="ah">Asian handicap</option>
              <option value="ou">Total goals</option>
            </Pick>
          )}
          <Pick label="Price taken" value={rule.price} onChange={(v) => set({ price: v as Rule["price"] })}>
            <option value="best">Best price</option>
            <option value="avg">Market average</option>
            <option value="pinnacle">Pinnacle</option>
          </Pick>
          <Range
            label="Bet when the edge is at least"
            min={0}
            max={15}
            value={Math.round(rule.min_edge * 100)}
            text={pct(rule.min_edge)}
            onChange={(v) => set({ min_edge: v / 100 })}
          />
          <Seg
            label="Stake"
            value={rule.staking}
            onChange={(staking) => set({ staking, size: staking === "kelly" ? 0.25 : 0.02 })}
            options={[
              ["kelly", "Kelly"],
              ["flat", "Flat"],
            ]}
          />
          {rule.staking === "kelly" ? (
            <Range
              label="Share of full Kelly"
              min={5}
              max={100}
              step={5}
              value={Math.round(rule.size * 100)}
              text={pct(rule.size)}
              onChange={(v) => set({ size: v / 100 })}
            />
          ) : (
            <Range
              label="Share of the starting bankroll"
              min={0.5}
              max={5}
              step={0.5}
              value={rule.size * 100}
              text={pct(rule.size, 1)}
              onChange={(v) => set({ size: v / 100 })}
            />
          )}
          <Range
            label="Biggest drop I accept"
            min={5}
            max={60}
            step={5}
            value={Math.round(rule.dd_limit * 100)}
            text={pct(rule.dd_limit)}
            onChange={(v) => set({ dd_limit: v / 100 })}
          />
          <Switch checked={rule.stop != null} onChange={(v) => set({ stop: v ? rule.dd_limit : null })}>
            Stop betting after a drop
          </Switch>
          {rule.stop != null && (
            <Range
              label="Stop at"
              min={5}
              max={60}
              step={5}
              value={Math.round(rule.stop * 100)}
              text={pct(rule.stop)}
              onChange={(v) => set({ stop: v / 100 })}
            />
          )}
          <Pick label="Look ahead" value={rule.horizon} onChange={(v) => set({ horizon: Number(v) })}>
            {[100, 300, 600, 1000].map((n) => (
              <option key={n} value={n}>
                {n} bets
              </option>
            ))}
          </Pick>
        </section>
      </div>
    </Page>
  );
}
