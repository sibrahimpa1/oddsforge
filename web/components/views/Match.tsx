"use client";

import { useEffect, useMemo, useState } from "react";
import { api, dateTime, Inputs, MatchCard, NO_CHANGE, post, Scenario, stage } from "@/lib/api";
import BetSlip from "../BetSlip";
import Page from "../Page";
import { Crest, Empty, ProbBar, Seg, State, useApi } from "../ui";
import Background from "./match/Background";
import InPlay from "./match/InPlay";
import Prices from "./match/Prices";
import WhatIf from "./match/WhatIf";

export type Absentee = { player_id: string; name: string; position: string; [k: string]: any };
export type Detail = MatchCard & {
  mode: "live" | "replay";
  model: any;
  model_name: string;
  controls: {
    context: boolean;
    neutral: boolean;
    lineups: boolean;
    market: boolean;
    now?: { rest_home: number; rest_away: number; altitude_m: number; turf: boolean; knockout: boolean };
  };
  price: "live" | "open" | "close";
  form: Record<"home" | "away", any[]>;
  h2h: any[];
  lineup_options?: { home: Absentee[]; away: Absentee[] };
  closing?: Record<"home" | "draw" | "away", number | null>;
  half_time?: [number, number] | null;
};

export default function Match({ id }: { id: string }) {
  const load = useApi<Detail>(`/api/matches/${id}`);
  const [view, setView] = useState<"prices" | "inplay" | "background">("prices");
  const [inputs, setInputs] = useState<Inputs>(NO_CHANGE);
  const [sc, setSc] = useState<Scenario | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const m = load.data;
  const key = useMemo(() => JSON.stringify(inputs), [inputs]);

  useEffect(() => {
    if (!m?.model) return;
    const c = new AbortController();
    const t = setTimeout(() => {
      post<Scenario>(`/api/matches/${id}/scenario`, JSON.parse(key), { signal: c.signal })
        .then((r) => {
          setSc(r);
          setErr(null);
        })
        .catch((e) => !c.signal.aborted && setErr(e.message));
    }, 120);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [id, key, m?.model]);

  if (!m)
    return (
      <Page title="Match" hideTitle>
        <State load={load} what="the match" height={260} />
      </Page>
    );

  const changed = key !== JSON.stringify(NO_CHANGE);
  const played = m.score;
  const xg = sc ? [sc.model.lam_h, sc.model.lam_a] : m.model ? [m.model.lam_h, m.model.lam_a] : null;
  const p = sc?.model.ladder["1x2"] ?? m.prediction?.p;
  const was = changed && sc ? [`was ${sc.base.home.toFixed(2)}`, `was ${sc.base.away.toFixed(2)}`] : [undefined, undefined];
  const where = stage(m.stage);
  return (
    <Page title={`${m.home.name} v ${m.away.name}`} hideTitle>
      <section className="card scorecard grid gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
          <span>
            {dateTime(m.kickoff)}
            {m.venue && `, ${m.venue}`}
          </span>
          <span className="flex flex-wrap gap-2">
            {changed && <span className="badge accent">Your what-if</span>}
            {where && <span className="badge">{where}</span>}
          </span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-6">
          {(["home", "away"] as const).map((s, i) => (
            <div key={s} className={`flex min-w-0 flex-col items-center gap-3 text-center ${i ? "order-3 sm:flex-row-reverse sm:text-right" : "sm:flex-row sm:text-left"}`}>
              <Crest t={m[s]} size={56} />
              <div className="min-w-0">
                <div className="text-[15px] font-semibold leading-tight sm:text-[20px]">
                  <span className="max-sm:hidden">{m[s].name}</span>
                  <span className="sm:hidden">{m[s].short}</span>
                </div>
                {xg && (
                  <div className="mt-1 text-[13px] text-muted">
                    <b className="text-[16px] text-ink">{xg[i].toFixed(2)}</b> xG
                    {was[i] && <span className="max-sm:block"> {was[i]}</span>}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div className="order-2 text-center">
            {played ? (
              <>
                <div className="text-[34px] font-semibold leading-none tracking-tight sm:text-[44px]">
                  {played.home} : {played.away}
                </div>
                {m.half_time && <div className="mt-1.5 text-[12px] text-muted">half-time {m.half_time.join(" : ")}</div>}
              </>
            ) : (
              <span className="grid size-12 place-items-center rounded-full bg-well text-muted">v</span>
            )}
          </div>
        </div>
        {p && <ProbBar p={p} names={[m.home.short, m.away.short]} />}
      </section>
      <Seg
        label="View"
        value={view}
        onChange={setView}
        options={[
          ["prices", "Prices"],
          ["inplay", "In play"],
          ["background", "Background"],
        ]}
      />
      {err && (
        <p role="alert" className="text-bad">
          {err}
        </p>
      )}
      {!m.model ? (
        <Empty icon="model" title="No prediction for this match" />
      ) : view === "prices" ? (
        <div className="workbench">
          <Prices m={m} sc={sc} changed={changed} />
          <WhatIf m={m} inputs={inputs} setInputs={setInputs} sc={sc} changed={changed} />
        </div>
      ) : view === "inplay" ? (
        <InPlay m={m} />
      ) : (
        <Background m={m} model={sc?.model ?? m.model} absent={inputs.absent} />
      )}
      <BetSlip dock={false} />
    </Page>
  );
}
