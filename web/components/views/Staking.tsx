"use client";

import { useEffect, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { pct, post, signed, whole } from "@/lib/api";
import Board from "../Board";
import { AXIS, TIP } from "../chart";
import { useApp } from "../Providers";
import { Pick, Range, Seg, useApi } from "../ui";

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
  const fan = o?.fan.map((f: any) => ({ bets: f.bets, wide: [f.p5, f.p95], mid: [f.p25, f.p75], median: f.p50 }));
  return (
    <>
      <Board
        title="Staking"
        left={{ name: "Median bankroll", note: "Starts at ×1.00", value: o ? x(o.median) : "–" }}
        right={{ name: `Drop of ${pct(rule.dd_limit)} or more`, note: "Chance along the way", value: o ? pct(o.over_limit) : "–" }}
      >
        {o ? `After ${o.horizon} bets, ${whole(o.paths)} simulated runs` : "\u00a0"}
      </Board>
      <main id="main" className="wrap workbench pt-6">
        <section className="side-panel grid content-start gap-5" aria-label="Betting rule">
          <h2>Betting rule</h2>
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
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={rule.stop != null} onChange={(e) => set({ stop: e.target.checked ? rule.dd_limit : null })} />
            Stop betting after a drop
          </label>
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

        <div className="min-w-0" aria-busy={busy}>
          {err && (
            <div role="alert" className="mb-4 flex items-center gap-4">
              <span className="text-down">{err}</span>
              <button className="btn" onClick={() => setAgain((n) => n + 1)}>
                Try again
              </button>
            </div>
          )}
          {!r && !err && <p className="soft">Running</p>}
          {r && !r.enough && (
            <p>
              Only {r.bets} past {r.bets === 1 ? "match fits" : "matches fit"} this rule. Lower the edge to simulate it.
            </p>
          )}
          {r?.enough && (
            <div className="grid gap-10">
              <p className="max-w-prose text-[18px]">
                {r.best_fraction > 0
                  ? `Up to ${pct(r.best_fraction)} of full Kelly keeps a ${pct(rule.dd_limit)} drop below a 1 in 10 chance.${r.roi_ci95[0] < 0 ? " The profit itself is not proven: it could be luck." : ""}`
                  : "No Kelly share makes money with this rule. The right stake is zero."}
              </p>
              <figure>
                <figcaption className="mb-2 flex flex-wrap gap-x-5 gap-y-1">
                  <h2 className="mr-2">Bankroll</h2>
                  <span>
                    <i className="key" style={{ background: "var(--color-board)" }} />
                    Median
                  </span>
                  <span>
                    <i className="key" style={{ background: "#4d73b8" }} />
                    Half of runs
                  </span>
                  <span>
                    <i className="key" style={{ background: "#27457f" }} />
                    9 in 10 runs
                  </span>
                </figcaption>
                <div className="h-72">
                  <ResponsiveContainer>
                    <ComposedChart data={fan} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                      <CartesianGrid stroke="var(--color-seat)" vertical={false} />
                      <XAxis dataKey="bets" type="number" domain={[0, "dataMax"]} ticks={[0, 1, 2, 3, 4].map((i) => Math.round(((o.horizon / 4) * i) / 5) * 5).filter((t) => t <= o.horizon)} {...AXIS} />
                      <YAxis tickFormatter={x} width={64} {...AXIS} />
                      <Tooltip
                        {...TIP}
                        formatter={(v: any) => (Array.isArray(v) ? v.map(x).join(" to ") : x(v))}
                        labelFormatter={(v) => `${v} bets`}
                      />
                      <Area name="9 in 10 runs" dataKey="wide" stroke="none" fill="#27457f" fillOpacity={1} isAnimationActive={false} />
                      <Area name="Half of runs" dataKey="mid" stroke="none" fill="#4d73b8" fillOpacity={1} isAnimationActive={false} />
                      <ReferenceLine y={1} stroke="var(--color-ink)" strokeDasharray="4 4" />
                      <Line name="Median" dataKey="median" stroke="var(--color-board)" strokeWidth={3} dot={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </figure>
              <div className="grid gap-x-12 gap-y-8 items-start lg:grid-cols-2">
                <table>
                  <caption className="mb-1 text-left">
                    <h2>Risk</h2>
                  </caption>
                  <tbody>
                    {[
                      ["Ends below the start", pct(o.loss)],
                      ["Typical biggest drop", pct(o.drawdown_median)],
                      ["Biggest drop, 1 run in 20", pct(o.drawdown_p95)],
                      ...(o.stopped != null ? [["Hits the stop", pct(o.stopped)]] : []),
                      ["Longest losing run so far", `${r.longest_losing_run} bets`],
                    ].map(([k, v]) => (
                      <tr key={k}>
                        <td>{k}</td>
                        <td className="num font-semibold">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <table>
                  <caption className="mb-1 text-left">
                    <h2>Kelly share</h2>
                  </caption>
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
                          <td>{pct(s.fraction)}</td>
                          <td className="num">{x(s.median)}</td>
                          <td className="num">{pct(s.risk)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <section>
                <h2 className="mb-2">What happened</h2>
                <p className="mb-3">
                  {whole(r.bets)} bets returned {signed(r.roi)} each (95% interval {signed(r.roi_ci95[0])} to {signed(r.roi_ci95[1])}).
                  The model expected {signed(r.model_ev)}.
                  {r.clv && ` ${pct(r.clv.beat)} beat the closing line, ${signed(r.clv.mean)} on average.`}
                </p>
                <div className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
                  <div className="h-56">
                    <ResponsiveContainer>
                      <LineChart data={r.history.curve} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                        <CartesianGrid stroke="var(--color-seat)" vertical={false} />
                        <XAxis dataKey="t" tickFormatter={(v) => v.slice(0, 4)} minTickGap={48} {...AXIS} />
                        <YAxis tickFormatter={x} width={64} {...AXIS} />
                        <Tooltip {...TIP} formatter={(v: number) => x(v)} />
                        <ReferenceLine y={1} stroke="var(--color-ink)" strokeDasharray="4 4" />
                        <Line name="Bankroll" dataKey="bank" stroke="var(--color-board)" strokeWidth={2} dot={false} isAnimationActive={false} />
                      </LineChart>
                    </ResponsiveContainer>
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
                          <td>{s.season}</td>
                          <td className="num">{s.bets}</td>
                          <td className="num">{signed(s.roi)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
