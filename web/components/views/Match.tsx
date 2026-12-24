"use client";

import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, dateTime, Inputs, MatchCard, NO_CHANGE, post, Scenario, stage } from "@/lib/api";
import BetSlip from "../BetSlip";
import Board from "../Board";
import { ProbBar, Seg, State, useApi } from "../ui";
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

export default function Match() {
  const { id } = useParams<{ id: string }>();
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
      <>
        <Board title="Match" left={{ name: "Home", value: "–" }} right={{ name: "Away", value: "–" }}>
          {" "}
        </Board>
        <main id="main" className="wrap">
          <State load={load} what="the match" />
        </main>
      </>
    );

  const changed = key !== JSON.stringify(NO_CHANGE);
  const played = m.score;
  const xg = sc ? [sc.model.lam_h, sc.model.lam_a] : m.model ? [m.model.lam_h, m.model.lam_a] : null;
  const p = sc?.model.ladder["1x2"] ?? m.prediction?.p;
  const was = changed && sc ? [`was ${sc.base.home.toFixed(2)}`, `was ${sc.base.away.toFixed(2)}`] : [undefined, undefined];
  return (
    <>
      <Board
        title={`${m.home.name} v ${m.away.name}`}
        left={{ name: m.home.name, note: was[0], value: xg?.[0].toFixed(2) ?? "–" }}
        right={{ name: m.away.name, note: was[1], value: xg?.[1].toFixed(2) ?? "–" }}
      >
        Expected goals{changed && ", your what-if"}.{" "}
        {played ? (
          <b className="font-semibold">
            Final score {played.home} : {played.away}
            {m.half_time && ` (${m.half_time[0]} : ${m.half_time[1]})`}.
          </b>
        ) : null}{" "}
        {dateTime(m.kickoff)}
        {m.venue && `, ${m.venue}`}
        {stage(m.stage) && `, ${stage(m.stage).toLowerCase().replace(/^(east|west)/, (x) => x[0].toUpperCase() + x.slice(1))}`}
      </Board>
      <main id="main" className="wrap with-slip pt-6">
        <div className="min-w-0">
          <div className="mb-6 flex flex-wrap items-center gap-x-8 gap-y-4">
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
            {p && view !== "inplay" && (
              <div className="min-w-[240px] flex-1">
                <ProbBar p={p} names={[m.home.short, m.away.short]} />
              </div>
            )}
          </div>
          {err && (
            <p role="alert" className="mb-4 text-down">
              {err}
            </p>
          )}
          {!m.model ? (
            <p>There is no prediction for this match.</p>
          ) : view === "prices" ? (
            <div className="workbench">
              <WhatIf m={m} inputs={inputs} setInputs={setInputs} sc={sc} changed={changed} />
              <Prices m={m} sc={sc} changed={changed} />
            </div>
          ) : view === "inplay" ? (
            <InPlay m={m} />
          ) : (
            <Background m={m} model={sc?.model ?? m.model} absent={inputs.absent} />
          )}
        </div>
        <BetSlip />
      </main>
    </>
  );
}
