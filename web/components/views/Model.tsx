"use client";

import { useState } from "react";
import { CartesianGrid, ComposedChart, ErrorBar, Line, ReferenceLine, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { dateTime, delta, pct, post, Side, signed, whole } from "@/lib/api";
import Board from "../Board";
import { AXIS, TIP } from "../chart";
import { useApp } from "../Providers";
import { Pick, Seg, State, useApi } from "../ui";

type League = "MLS" | "EPL";
type Desk = {
  model: string;
  can_roll_back: boolean;
  models: { key: string; name: string; about: string }[];
  history: { action: string; model: string; previous: string; at: string }[];
};
type Ci = { delta: number; lo: number; hi: number };
type Lab = {
  seasons: string[];
  from: string;
  to: string;
  n: number;
  segments: ({ name: string; key: string; n: number; champion: number; challenger: number; market: number; small: boolean } & Ci)[];
  models: Record<string, { log_loss: number; brier: number; ece: number; reliability: Record<Side, { pred: number; obs: number; n: number; lo: number; hi: number }[]> }>;
  challenger_vs_champion?: Ci;
  champion_vs_market?: Ci;
};
type Gates = { pass: boolean; checks: { key: string; label: string; pass: boolean; detail: string }[] };
const COLORS = { champion: "var(--color-board)", challenger: "var(--color-away)", market: "var(--color-ink)" };
const ci = (d: Ci) => `${delta(d.delta, 4)} (${delta(d.lo, 4)} to ${delta(d.hi, 4)})`;

function Reliability({ lab, series, outcome }: { lab: Lab; series: [string, string, string][]; outcome: Side }) {
  return (
    <div className="h-80">
      <ResponsiveContainer>
        <ComposedChart margin={{ top: 8, right: 12, bottom: 20, left: 0 }}>
          <CartesianGrid stroke="var(--color-seat)" />
          <XAxis
            type="number"
            dataKey="pred"
            domain={[0, "auto"]}
            tickFormatter={(v) => pct(v)}
            label={{ value: "Predicted", position: "insideBottom", offset: -12, fill: "var(--color-soft)", fontSize: 13 }}
            {...AXIS}
          />
          <YAxis
            type="number"
            domain={[0, "auto"]}
            tickFormatter={(v) => pct(v)}
            label={{ value: "Happened", angle: -90, position: "insideLeft", offset: 10, fill: "var(--color-soft)", fontSize: 13 }}
            {...AXIS}
          />
          <Tooltip {...TIP} formatter={(v: any) => pct(v, 1)} labelFormatter={() => ""} />
          <ReferenceLine segment={[{ x: 0, y: 0 }, { x: 0.8, y: 0.8 }]} stroke="var(--color-draw)" strokeDasharray="4 4" ifOverflow="hidden" />
          {series.map(([key, name, color], i) => {
            const data = lab.models[key].reliability[outcome].map((b) => ({ ...b, err: [b.obs - b.lo, b.hi - b.obs] }));
            return i === 0 ? (
              <Scatter key={key} name={name} data={data} dataKey="obs" fill={color} isAnimationActive={false} line={{ stroke: color, strokeWidth: 2 }}>
                <ErrorBar dataKey="err" direction="y" width={4} stroke={color} strokeOpacity={0.7} />
              </Scatter>
            ) : (
              <Scatter key={key} name={name} data={data} dataKey="obs" fill={color} isAnimationActive={false} line={{ stroke: color, strokeWidth: 1.5 }} />
            );
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function Compare({ league, desk, reload }: { league: League; desk: Desk; reload: () => void }) {
  const { me, withPlayer, notify } = useApp();
  const others = desk.models.filter((m) => m.key !== desk.model);
  const [pickd, setPicked] = useState("");
  const rival = others.some((m) => m.key === pickd) ? pickd : (others.find((m) => m.key.endsWith("blend")) ?? others[0]).key;
  const [segment, setSegment] = useState("season");
  const [only, setOnly] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [outcome, setOutcome] = useState<Side>("home");
  const [busy, setBusy] = useState(false);
  const name = (k: string) => desk.models.find((m) => m.key === k)?.name ?? k;

  const q = new URLSearchParams({ champion: desk.model, challenger: rival, segment });
  if (only) q.set("only", only);
  if (from) q.set("season_from", from);
  if (to) q.set("season_to", to);
  const load = useApi<Lab>(`/api/lab/${league}?${q}`);
  const gates = useApi<Gates>(`/api/lab/${league}/gates?challenger=${rival}`, `${me?.name}${desk.model}`);
  const lab = load.data;
  const ok = lab && lab.models[desk.model] && lab.models[rival];

  const act = async (what: "promote" | "rollback") => {
    setBusy(true);
    try {
      const d = await post<Desk>(`/api/desk/${league}/${what}`, what === "promote" ? { model: rival } : {});
      reload();
      notify(
        `${name(d.model)} now prices your ${league === "MLS" ? "MLS" : "Premier League"} matches`,
        what === "promote" ? () => act("rollback") : undefined,
      );
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const series: [string, string, string][] = [
    [desk.model, name(desk.model), COLORS.champion],
    [rival, name(rival), COLORS.challenger],
    ["market", "Pinnacle close", COLORS.market],
  ];
  return (
    <div className="grid gap-10">
      <div className="flex flex-wrap items-end gap-4">
        <Pick label="Compare with" value={rival} onChange={setPicked}>
          {others.map((m) => (
            <option key={m.key} value={m.key}>
              {m.name}
            </option>
          ))}
        </Pick>
        <Pick label="From" value={from || lab?.from || ""} onChange={(v) => (setFrom(v), setOnly(null))}>
          {(lab?.seasons ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Pick>
        <Pick label="To" value={to || lab?.to || ""} onChange={(v) => (setTo(v), setOnly(null))}>
          {(lab?.seasons ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Pick>
        <Pick label="Split by" value={segment} onChange={(v) => (setSegment(v), setOnly(null))}>
          <option value="season">Season</option>
          <option value="favourite">Favourite&apos;s chance</option>
          <option value="month">Month</option>
          {league === "MLS" && <option value="stage">Stage</option>}
          {league === "MLS" && <option value="travel">Away travel</option>}
        </Pick>
      </div>
      <State load={load} what="the comparison" />
      {lab && (
        <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
          <section className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2>Predicted and happened{only && `, ${lab.segments.find((s) => s.key === only)?.name ?? only}`}</h2>
              <Seg
                label="Outcome"
                value={outcome}
                onChange={setOutcome}
                options={[
                  ["home", "Home"],
                  ["draw", "Draw"],
                  ["away", "Away"],
                ]}
              />
            </div>
            {ok ? (
              <>
                <Reliability lab={lab} series={series} outcome={outcome} />
                <table className="mt-4">
                  <thead>
                    <tr>
                      <th>{whole(lab.n)} matches</th>
                      <th className="num">Log-loss</th>
                      <th className="num">Brier</th>
                      <th className="num">Calibration error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {series.map(([k, n, c]) => (
                      <tr key={k}>
                        <td>
                          <i className="key" style={{ background: c }} />
                          {n}
                        </td>
                        <td className="num font-semibold">{lab.models[k].log_loss.toFixed(4)}</td>
                        <td className="num">{lab.models[k].brier.toFixed(4)}</td>
                        <td className="num">{lab.models[k].ece.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : (
              <p>{lab.n} matches are too few to judge a model.</p>
            )}
          </section>
          <section className="min-w-0">
            <h2 className="mb-3">Log-loss by {({ season: "season", favourite: "favourite's chance", month: "month", stage: "stage", travel: "away travel" } as any)[segment]}</h2>
            <table>
              <thead>
                <tr>
                  <th>Matches</th>
                  <th className="num">{name(desk.model)}</th>
                  <th className="num">{name(rival)}</th>
                  <th className="num">Market</th>
                </tr>
              </thead>
              <tbody>
                {lab.segments.map((s) => {
                  const clear = s.hi < 0 || s.lo > 0;
                  return (
                    <tr key={s.key} className={only === s.key ? "bg-seat" : ""}>
                      <td>
                        <button className="link text-left" aria-pressed={only === s.key} disabled={s.small} onClick={() => setOnly(only === s.key ? null : s.key)}>
                          {s.name}
                        </button>{" "}
                        <span className="soft small">{s.n}</span>
                      </td>
                      <td className={`num ${clear && s.delta > 0 ? "font-semibold text-up" : ""}`}>{s.champion.toFixed(3)}</td>
                      <td className={`num ${clear && s.delta < 0 ? "font-semibold text-up" : ""}`}>{s.challenger.toFixed(3)}</td>
                      <td className="num soft">{s.market.toFixed(3)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="small soft mt-3">Lower is better. Green marks a difference that chance does not explain (95%).</p>
          </section>
          <section className="side-panel lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h2>Put {name(rival)} in charge</h2>
              <div className="flex gap-3">
                {desk.can_roll_back && (
                  <button className="btn" disabled={busy} onClick={() => act("rollback")}>
                    Roll back
                  </button>
                )}
                <button className="btn go" disabled={busy || !gates.data?.pass} onClick={() => withPlayer(() => act("promote"))}>
                  Promote
                </button>
              </div>
            </div>
            <State load={gates} what="the checks" />
            {gates.data && (
              <ul className="mt-3">
                {gates.data.checks.map((c) => (
                  <li key={c.key} className="grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 border-t border-seat py-2 sm:grid-cols-[56px_minmax(0,1fr)_auto]">
                    <span className={`font-semibold ${c.pass ? "text-up" : "text-down"}`}>{c.pass ? "Pass" : "Fail"}</span>
                    <span>{c.label}</span>
                    <span className="soft max-sm:col-start-2">{c.detail.replace(/(^|[ (])-/g, "$1\u2212")}</span>
                  </li>
                ))}
              </ul>
            )}
            {desk.history.length > 0 && (
              <>
                <h3 className="mb-1 mt-5">History</h3>
                <ul>
                  {desk.history.slice(0, 6).map((h, i) => (
                    <li key={i} className="flex justify-between gap-4 border-t border-seat py-2">
                      <span>
                        {h.action === "promote" ? "Promoted" : "Rolled back to"} {name(h.model)}
                      </span>
                      <span className="soft small">{dateTime(h.at)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function Backtest({ league }: { league: League }) {
  const load = useApi<any>("/api/backtest");
  const r = load.data;
  if (!r) return <State load={load} what="the backtest" />;
  const bets = (league === "MLS" ? r.mls : r.epl).betting as any[];
  const audit = r.mls.leakage_audit;
  const ht = r.epl.inplay.scores;
  const clean = (n: string) => n.replace(/^EPL /, "").replace(" model:", ",").replace(" pooled:", " blended,").replace(", CLV vs Pinnacle close", "").replace(">=", "at least");
  return (
    <div className="grid gap-10">
      <section>
        <h2 className="mb-3">Betting on the holdout seasons</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th className="num">Bets</th>
                <th className="num wide-only">Expected</th>
                <th className="num">Return</th>
                <th className="num wide-only">95% interval</th>
                {league === "EPL" && <th className="num">Beat the close</th>}
              </tr>
            </thead>
            <tbody>
              {bets.map((b) => (
                <tr key={b.strategy.name}>
                  <td>{clean(b.strategy.name)}</td>
                  <td className="num">{whole(b.bets)}</td>
                  <td className="num wide-only">{signed(b.avg_model_ev)}</td>
                  <td className="num font-semibold">{signed(b.roi)}</td>
                  <td className="num wide-only">
                    {signed(b.roi_ci95[0])} to {signed(b.roi_ci95[1])}
                  </td>
                  {league === "EPL" && <td className="num">{pct(b.clv_positive_share)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        {league === "MLS" ? (
          <table>
            <caption className="mb-2 text-left">
              <h2>The same model with a leak</h2>
            </caption>
            <thead>
              <tr>
                <th>Ratings fitted on</th>
                <th className="num">Log-loss</th>
                <th className="num">Return</th>
              </tr>
            </thead>
            <tbody>
              {[
                ["Earlier matches only", audit.walk_forward],
                ["The season being tested", audit.in_sample_leak],
              ].map(([k, v]: any) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="num">{(v.log_loss ?? v.metrics?.log_loss)?.toFixed(4) ?? "–"}</td>
                  <td className="num font-semibold">{signed(v.betting.roi)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table>
            <caption className="mb-2 text-left">
              <h2>In-play model at half-time</h2>
            </caption>
            <thead>
              <tr>
                <th>Price from</th>
                <th className="num">Log-loss</th>
              </tr>
            </thead>
            <tbody>
              {[
                ["Before the match", ht.pregame_price],
                ["Score and clock", ht.score_and_clock],
                ["Score, clock and who leads", ht.with_score_state],
              ].map(([k, v]: any) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="num font-semibold">{v.log_loss.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default function Model() {
  const { me, ready } = useApp();
  const [league, setLeague] = useState<League>("MLS");
  const [view, setView] = useState<"compare" | "backtest">("compare");
  const desk = useApi<Desk>(ready ? `/api/desk/${league}` : null, me?.name);
  const d = desk.data && desk.data.model.startsWith(league.toLowerCase()) ? desk.data : null;
  const top = useApi<Lab>(d ? `/api/lab/${league}?champion=${d.model}&challenger=${d.model}` : null);
  const t = d && top.data?.models[d.model] ? top.data : null;
  return (
    <>
      <Board
        title="Model"
        left={{ name: d?.models.find((m) => m.key === d.model)?.name ?? "Model", note: "In charge", value: t && d ? t.models[d.model].log_loss.toFixed(3) : "–" }}
        right={{ name: "Pinnacle close", note: "The market", value: t ? t.models.market.log_loss.toFixed(3) : "–" }}
      >
        {t ? `Log-loss over ${whole(t.n)} matches, ${t.from} to ${t.to}. Lower wins.` : "\u00a0"}
      </Board>
      <main id="main" className="wrap pt-6">
        <div className="mb-6 flex flex-wrap gap-4">
          <Seg
            label="League"
            value={league}
            onChange={setLeague}
            options={[
              ["MLS", "MLS"],
              ["EPL", "Premier League"],
            ]}
          />
          <Seg
            label="View"
            value={view}
            onChange={setView}
            options={[
              ["compare", "Compare"],
              ["backtest", "Backtest"],
            ]}
          />
        </div>
        {!d ? <State load={desk} what="the model" /> : view === "compare" ? <Compare key={league} league={league} desk={d} reload={desk.reload} /> : <Backtest league={league} />}
      </main>
    </>
  );
}
