"use client";

import { Fragment, useState } from "react";
import { api, delta, Inputs, NO_CHANGE, post, Saved, Scenario } from "@/lib/api";
import Icon from "../../Icon";
import { useApp } from "../../Providers";
import { Chip, Pick, Range, Switch, useApi } from "../../ui";
import type { Detail } from "../Match";

const STEP: Record<string, string> = {
  ratings: "Team ratings",
  context: "Rest, travel, venue",
  calibration: "Calibration",
  blend: "Market blend",
  absences: "Players out",
  goals: "Conditions",
  judgement: "Your adjustment",
  market: "Market weight",
};
const change = (x: number) => (x ? `${delta(x, 0)}%` : "none");

export default function WhatIf({
  m,
  inputs,
  setInputs,
  sc,
  changed,
}: {
  m: Detail;
  inputs: Inputs;
  setInputs: (f: Inputs | ((x: Inputs) => Inputs)) => void;
  sc: Scenario | null;
  changed: boolean;
}) {
  const { me, withPlayer, notify } = useApp();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const saved = useApi<Saved[]>(me ? `/api/matches/${m.id}/scenarios` : null, me?.name);
  const c = m.controls;
  const now = c.now;
  const set = (x: Partial<Inputs>) => setInputs((i) => ({ ...i, ...x }));
  // choosing the value the model already uses is the same as not touching it
  const own = <K extends "turf" | "knockout">(k: K, v: boolean) => set({ [k]: v === now?.[k] ? null : v } as Partial<Inputs>);
  const rest = (k: "rest_home" | "rest_away", label: string) => (
    <Pick label={label} value={inputs[k] ?? ""} onChange={(v) => set({ [k]: v ? Number(v) : null })}>
      <option value="">{now?.[k] === 14 ? "14+ days" : `${now?.[k]} days`}</option>
      {[2, 3, 4, 5, 7, 10, 14]
        .filter((d) => d !== now?.[k])
        .map((d) => (
          <option key={d} value={d}>
            {d === 14 ? "14+ days" : `${d} days`}
          </option>
        ))}
    </Pick>
  );

  const store = async (n: string, x: Inputs) => {
    await post(`/api/matches/${m.id}/scenarios`, { name: n, inputs: x });
    saved.reload();
  };
  const save = async () => {
    setBusy(true);
    try {
      await store(name || "What-if", inputs);
      setName("");
      notify("What-if saved");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drop = async (x: Saved) => {
    try {
      await api(`/api/scenarios/${x.id}`, { method: "DELETE" });
      saved.reload();
      notify(`${x.name} deleted`, () => store(x.name, x.inputs).catch((e) => notify(e.message)));
    } catch (e) {
      notify((e as Error).message);
    }
  };

  return (
    <section className="card grid content-start gap-5" aria-label="What if">
      <div className="flex min-h-[34px] items-center justify-between">
        <Chip icon="sliders">What if</Chip>
        {changed && (
          <button className="btn sm" onClick={() => setInputs(NO_CHANGE)}>
            <Icon name="reset" size={14} /> Reset
          </button>
        )}
      </div>

      {c.lineups && m.lineup_options && (
        <details className="well group py-0!">
          <summary className="flex min-h-11 list-none items-center justify-between [&::-webkit-details-marker]:hidden">
            Players out
            <span className="flex items-center gap-2">
              <span className={`badge ${inputs.absent.length ? "accent" : ""}`}>{inputs.absent.length || "none"}</span>
              <span className="transition-transform group-open:rotate-90">
                <Icon name="next" size={16} />
              </span>
            </span>
          </summary>
          {(["home", "away"] as const).map((side) => (
            <fieldset key={side} className="mb-3 border-t border-line pt-2">
              <legend className="small float-left mb-1 w-full text-muted">{m[side].short}</legend>
              <div className="clear-both grid max-h-56 gap-1 overflow-y-auto pr-1">
                {m.lineup_options![side].map((x) => (
                  <label key={x.player_id} className="flex min-h-8 cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={inputs.absent.includes(x.player_id)}
                      onChange={(e) =>
                        set({
                          absent: e.target.checked
                            ? [...inputs.absent, x.player_id]
                            : inputs.absent.filter((a) => a !== x.player_id),
                        })
                      }
                    />
                    <span className="min-w-0 flex-1 truncate">{x.name}</span>
                    <span className="small text-muted">{x.position}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </details>
      )}

      {c.context && now && (
        <div className="grid grid-cols-2 items-end gap-3">
          {rest("rest_home", `${m.home.short} rest`)}
          {rest("rest_away", `${m.away.short} rest`)}
        </div>
      )}
      <div className="grid gap-3">
        {c.neutral && (
          <Switch checked={inputs.neutral} onChange={(v) => set({ neutral: v })}>
            Neutral venue
          </Switch>
        )}
        {c.context && now && (
          <>
            <Switch checked={inputs.turf ?? now.turf} onChange={(v) => own("turf", v)}>
              Artificial turf
            </Switch>
            <Switch checked={inputs.knockout ?? now.knockout} onChange={(v) => own("knockout", v)}>
              Knockout match
            </Switch>
            <Range
              label="Altitude"
              min={0}
              max={2500}
              step={50}
              value={inputs.altitude_m ?? now.altitude_m}
              text={`${inputs.altitude_m ?? now.altitude_m} m`}
              onChange={(v) => set({ altitude_m: v })}
            />
          </>
        )}
      </div>
      <Range
        label="Goals, for weather or style"
        min={-40}
        max={40}
        value={inputs.goals_pct}
        text={change(inputs.goals_pct)}
        onChange={(v) => set({ goals_pct: v })}
      />
      <Range
        label={`${m.home.short} attack`}
        min={-50}
        max={50}
        value={inputs.home_pct}
        text={change(inputs.home_pct)}
        onChange={(v) => set({ home_pct: v })}
      />
      <Range
        label={`${m.away.short} attack`}
        min={-50}
        max={50}
        value={inputs.away_pct}
        text={change(inputs.away_pct)}
        onChange={(v) => set({ away_pct: v })}
      />
      {c.market && (
        <Range
          label="Trust in the market"
          min={0}
          max={100}
          step={5}
          value={inputs.market_weight * 100}
          text={`${Math.round(inputs.market_weight * 100)}%`}
          onChange={(v) => set({ market_weight: v / 100 })}
        />
      )}

      {sc && (
        <dl className="well grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 gap-y-1.5 text-[13px]">
          <dt className="text-muted">Expected goals</dt>
          <dd className="num text-muted">Home</dd>
          <dd className="num text-muted">Away</dd>
          {sc.steps.map((s, i) => {
            const b = sc.steps[i - 1];
            return (
              <Fragment key={s.key}>
                <dt>{STEP[s.key]}</dt>
                <dd className="num">{b ? delta(s.home - b.home) : s.home.toFixed(2)}</dd>
                <dd className="num">{b ? delta(s.away - b.away) : s.away.toFixed(2)}</dd>
              </Fragment>
            );
          })}
          <dt className="mt-1 font-semibold">Total</dt>
          <dd className="num mt-1 font-semibold">{sc.model.lam_h.toFixed(2)}</dd>
          <dd className="num mt-1 font-semibold">{sc.model.lam_a.toFixed(2)}</dd>
        </dl>
      )}

      {changed && (
        <form
          className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            withPlayer(save);
          }}
        >
          <label className="field">
            <span>Name</span>
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="What-if" />
          </label>
          <button className="btn" disabled={busy}>
            Save
          </button>
        </form>
      )}
      {me && saved.data && saved.data.length > 0 && (
        <div>
          <h3 className="mb-2">Saved</h3>
          <ul className="grid gap-2">
            {saved.data.map((x) => (
              <li key={x.id} className="well flex items-center gap-2 py-1.5! pr-1.5!">
                <button className="min-w-0 flex-1 text-left hover:text-accent" onClick={() => setInputs(x.inputs)}>
                  <span className="block truncate font-medium">{x.name}</span>
                  <span className="sub">
                    {x.result.home.toFixed(2)} : {x.result.away.toFixed(2)}
                  </span>
                </button>
                <button className="grid size-9 place-items-center rounded-lg text-muted hover:bg-lift hover:text-ink" onClick={() => drop(x)} aria-label={`Delete ${x.name}`}>
                  <Icon name="trash" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
