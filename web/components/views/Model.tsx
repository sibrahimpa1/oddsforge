"use client";

import { useState } from "react";
import { dateTime, delta, pct, post, Side, signed, whole } from "@/lib/api";
import Icon from "../Icon";
import Page from "../Page";
import Plot, { Legend } from "../Plot";
import { useApp } from "../Providers";
import { Chip, Edge, Pick, Seg, State, useApi } from "../ui";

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
const COLORS = { champion: "var(--color-home)", challenger: "var(--color-away)", market: "#e2e8f0" };
const SPLIT: Record<string, string> = { season: "season", favourite: "favourite's chance", month: "month", stage: "stage", travel: "away travel" };

function Reliability({ lab, series, outcome }: { lab: Lab; series: [string, string, string][]; outcome: Side }) {
  const layers = series.map(([key, name, color], i) => ({
    name,
    color,
    kind: "dots" as const,
    width: i ? 1.5 : 2.5,
    // one set of error bars is enough to judge the size of the noise
    points: lab.models[key].reliability[outcome].map((b): [number, number, number?, number?] => (i ? [b.pred, b.obs] : [b.pred, b.obs, b.lo, b.hi])),
  }));
  const top = Math.ceil(Math.max(...layers.flatMap((l) => l.points.map((q) => Math.max(q[0], q[1])))) * 10 + 0.5) / 10;
  return (
    <Plot
      label="Predicted chance against how often it happened"
      height={330}
      x={[0, top]}
      y={[0, top]}
      fx={(v) => pct(v)}
      fy={(v) => pct(v)}
      diagonal
      layers={layers}
      axes={["Predicted", "Happened"]}
      tipTitle={() => "Predicted, happened"}
      tipValue={(q) => `${pct(q[0], 1)}, ${pct(q[1], 1)}`}
    />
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
  const passed = gates.data?.checks.filter((c) => c.pass).length ?? 0;
  const champion = ok && lab.models[desk.model];
  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="card hero flex flex-col">
          <span className="badge self-start">In charge</span>
          <h2 className="mt-3.5 text-[22px]! leading-tight">{name(desk.model)}</h2>
          {champion && (
            <>
              <p className="mt-5">Log-loss over {whole(lab.n)} matches, lower is better</p>
              <p className="text-[38px] font-semibold leading-tight tracking-tight">{champion.log_loss.toFixed(4)}</p>
              <dl className="mt-5 grid gap-2">
                {series.slice(1).map(([k, n]) => (
                  <div key={k} className="flex items-center justify-between gap-3 rounded-[14px] bg-black/20 px-4 py-3">
                    <dt>{n}</dt>
                    <dd className="flex items-baseline gap-3">
                      <b className="text-[16px]">{lab.models[k].log_loss.toFixed(4)}</b>
                      <span className="w-14 text-right">{delta(lab.models[k].log_loss - champion.log_loss, 4)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          <div className="mt-auto pt-5">
            {desk.can_roll_back && (
              <button className="btn" disabled={busy} onClick={() => act("rollback")}>
                <Icon name="undo" size={16} /> Roll back
              </button>
            )}
          </div>
        </section>
        <section className="card flush">
          <div className="card-head">
            <Chip icon="compare">Challenger</Chip>
            {gates.data && (
              <span className={`badge ${gates.data.pass ? "good" : "bad"}`}>
                {passed} of {gates.data.checks.length} checks passed
              </span>
            )}
            <button className="btn go sm end" disabled={busy || !gates.data?.pass} onClick={() => withPlayer(() => act("promote"))}>
              Promote
            </button>
          </div>
          <div className="border-b border-line px-6 py-4">
            <Pick label="Compare with" value={rival} onChange={setPicked}>
              {others.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.name}
                </option>
              ))}
            </Pick>
          </div>
          {!gates.data || gates.err ? <State load={gates} what="the checks" /> : null}
          {gates.data && (
            <ul className="list">
              {gates.data.checks.map((c) => (
                <li key={c.key}>
                  <span className={c.pass ? "text-good" : "text-bad"}>
                    <Icon name={c.pass ? "pass" : "fail"} size={20} />
                    <span className="sr-only">{c.pass ? "Pass" : "Fail"}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    {c.label}
                    <span className="sub">{c.detail.replace(/(^|[ (])-/g, "$1\u2212")}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card grid grid-cols-2 gap-4 sm:grid-cols-3">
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
        <div className="max-sm:col-span-2">
          <Pick label="Split by" value={segment} onChange={(v) => (setSegment(v), setOnly(null))}>
            <option value="season">Season</option>
            <option value="favourite">Favourite&apos;s chance</option>
            <option value="month">Month</option>
            {league === "MLS" && <option value="stage">Stage</option>}
            {league === "MLS" && <option value="travel">Away travel</option>}
          </Pick>
        </div>
      </section>
      {!lab || load.err ? <State load={load} what="the comparison" height={420} /> : null}
      {lab && (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <section className="card flush fold">
            <div className="card-head">
              <Chip icon="chart">Predicted and happened</Chip>
              {only && <span className="badge accent">{lab.segments.find((s) => s.key === only)?.name ?? only}</span>}
              <div className="end">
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
            </div>
            {ok ? (
              <>
                <div className="p-5">
                  <Reliability lab={lab} series={series} outcome={outcome} />
                </div>
                <table className="border-t border-line">
                  <thead>
                    <tr>
                      <th>{whole(lab.n)} matches</th>
                      <th className="num">Log-loss</th>
                      <th className="num wide-only">Brier</th>
                      <th className="num">Calibration error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {series.map(([k, n, c]) => (
                      <tr key={k}>
                        <td>
                          <span className="flex items-center gap-2.5">
                            <i className="dot" style={{ background: c }} />
                            {n}
                          </span>
                        </td>
                        <td className="num font-semibold">{lab.models[k].log_loss.toFixed(4)}</td>
                        <td className="num wide-only">{lab.models[k].brier.toFixed(4)}</td>
                        <td className="num">{lab.models[k].ece.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : (
              <p className="px-6 py-8">{lab.n} matches are too few to judge a model.</p>
            )}
          </section>
          <div className="grid min-w-0 gap-5">
            <section className="card flush fold">
              <div className="card-head">
                <Chip icon="layers">Log-loss by {SPLIT[segment]}</Chip>
              </div>
              <div className="border-b border-line px-6 py-3">
                <Legend items={series.map(([, n, c]) => [n, c])} />
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Matches</th>
                    <th className="wide-only w-[28%]">
                      <span className="sr-only">Log-loss marks</span>
                    </th>
                    <th className="num">In charge</th>
                    <th className="num">Challenger</th>
                    <th className="num">Market</th>
                  </tr>
                </thead>
                <tbody>
                  {lab.segments.map((s) => {
                    const clear = s.hi < 0 || s.lo > 0;
                    const all = lab.segments.flatMap((q) => [q.champion, q.challenger, q.market]);
                    const [lo, hi] = [Math.min(...all), Math.max(...all)];
                    const mark = (v: number, color: string) => <i className="absolute top-0 size-2.5 -translate-x-1/2 rounded-full" style={{ left: `${((v - lo) / (hi - lo || 1)) * 100}%`, background: color }} />;
                    return (
                      <tr key={s.key} className={only === s.key ? "bg-soft" : ""}>
                        <td className="py-2!">
                          <button
                            className="min-h-9 text-left font-medium hover:text-accent disabled:cursor-default disabled:text-muted"
                            aria-pressed={only === s.key}
                            disabled={s.small}
                            onClick={() => setOnly(only === s.key ? null : s.key)}
                          >
                            {s.name}
                            <span className="sub">{s.n} matches</span>
                          </button>
                        </td>
                        <td className="wide-only" aria-hidden>
                          <span className="relative mx-1.5 block h-2.5 before:absolute before:inset-x-0 before:top-1 before:h-0.5 before:rounded-full before:bg-lift">
                            {mark(s.market, COLORS.market)}
                            {mark(s.challenger, COLORS.challenger)}
                            {mark(s.champion, COLORS.champion)}
                          </span>
                        </td>
                        <td className="num">{clear && s.delta > 0 ? <span className="badge good">{s.champion.toFixed(3)}</span> : s.champion.toFixed(3)}</td>
                        <td className="num">{clear && s.delta < 0 ? <span className="badge good">{s.challenger.toFixed(3)}</span> : s.challenger.toFixed(3)}</td>
                        <td className="num text-muted">{s.market.toFixed(3)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="border-t border-line px-6 py-3 text-[12px] text-muted">Green marks a difference that chance does not explain (95%).</p>
            </section>
            {desk.history.length > 0 && (
              <section className="card flush">
                <div className="card-head">
                  <Chip icon="replay">History</Chip>
                </div>
                <ul className="list">
                  {desk.history.slice(0, 6).map((h, i) => (
                    <li key={i}>
                      <span className="min-w-0 flex-1">
                        {h.action === "promote" ? "Promoted" : "Rolled back to"} <b>{name(h.model)}</b>
                      </span>
                      <span className="text-[12px] text-muted">{dateTime(h.at)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      )}
    </>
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
  // every rule on one scale, so the bars and their intervals can be compared
  const [lo, hi] = [Math.min(...bets.map((b) => b.roi_ci95[0]), 0), Math.max(...bets.map((b) => b.roi_ci95[1]), 0)];
  const at = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <>
      <section className="card flush fold">
        <div className="card-head">
          <Chip icon="coins">Betting on the holdout seasons</Chip>
        </div>
        <table>
          <thead>
            <tr>
              <th>Rule</th>
              <th className="num wide-only">Expected</th>
              <th className="wide-only w-[30%] text-center!">95% interval</th>
              <th className="num">Return</th>
              {league === "EPL" && <th className="num">Beat the close</th>}
            </tr>
          </thead>
          <tbody>
            {bets.map((b) => (
              <tr key={b.strategy.name}>
                <td>
                  <b>{clean(b.strategy.name)}</b>
                  <span className="sub">{whole(b.bets)} bets</span>
                </td>
                <td className="num wide-only text-muted">{signed(b.avg_model_ev)}</td>
                <td className="wide-only">
                  <span className="sr-only">
                    {signed(b.roi_ci95[0])} to {signed(b.roi_ci95[1])}
                  </span>
                  <span className="relative block h-3" aria-hidden title={`${signed(b.roi_ci95[0])} to ${signed(b.roi_ci95[1])}`}>
                    <i className="absolute -inset-y-2 border-l border-dashed border-draw" style={{ left: at(0) }} />
                    <i className="absolute inset-y-1 rounded-full bg-home/40" style={{ left: at(b.roi_ci95[0]), right: `calc(100% - ${at(b.roi_ci95[1])})` }} />
                    <i className="absolute inset-y-0 size-3 -translate-x-1/2 rounded-full bg-home" style={{ left: at(b.roi) }} />
                  </span>
                </td>
                <td className="num">
                  <Edge v={b.roi}>{signed(b.roi)}</Edge>
                </td>
                {league === "EPL" && <td className="num">{pct(b.clv_positive_share)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card flush fold">
        <div className="card-head">
          <Chip icon={league === "MLS" ? "warn" : "clock"}>{league === "MLS" ? "The same model with a leak" : "In-play model at half-time"}</Chip>
        </div>
        {league === "MLS" ? (
          <table>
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
                  <td className="font-medium">{k}</td>
                  <td className="num">{(v.log_loss ?? v.metrics?.log_loss)?.toFixed(4) ?? "–"}</td>
                  <td className="num">
                    <Edge v={v.betting.roi}>{signed(v.betting.roi)}</Edge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table>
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
                  <td className="font-medium">{k}</td>
                  <td className="num font-semibold">{v.log_loss.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

export default function Model() {
  const { me, ready } = useApp();
  const [league, setLeague] = useState<League>("MLS");
  const [view, setView] = useState<"compare" | "backtest">("compare");
  const desk = useApi<Desk>(ready ? `/api/desk/${league}` : null, me?.name);
  const d = desk.data && desk.data.model.startsWith(league.toLowerCase()) ? desk.data : null;
  return (
    <Page
      title="Model"
      actions={
        <>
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
        </>
      }
    >
      {!d ? <State load={desk} what="the model" height={320} /> : view === "compare" ? <Compare key={league} league={league} desk={d} reload={desk.reload} /> : <Backtest league={league} />}
    </Page>
  );
}
