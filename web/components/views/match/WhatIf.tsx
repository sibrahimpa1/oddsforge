"use client";

import { useState } from "react";
import { api, delta, Inputs, NO_CHANGE, post, Saved, Scenario } from "@/lib/api";
import { useApp } from "../../Providers";
import { Pick, Range, useApi } from "../../ui";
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
    <section className="controls side-panel grid content-start gap-5" aria-label="What if">
      <div className="flex items-center justify-between">
        <h2>What if</h2>
        {changed && (
          <button className="link small" onClick={() => setInputs(NO_CHANGE)}>
            Reset
          </button>
        )}
      </div>

      {c.lineups && m.lineup_options && (
        <details>
          <summary className="cursor-pointer font-medium">
            Players out <span className="soft font-normal">{inputs.absent.length || "none"}</span>
          </summary>
          {(["home", "away"] as const).map((side) => (
            <fieldset key={side} className="mt-3">
              <legend className="small soft mb-1">{m[side].short}</legend>
              <div className="grid max-h-56 gap-1 overflow-y-auto pr-1">
                {m.lineup_options![side].map((x) => (
                  <label key={x.player_id} className="flex items-center gap-2 py-0.5">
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
                    <span className="small soft">{x.position}</span>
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
      <div className="grid gap-2">
        {c.neutral && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={inputs.neutral} onChange={(e) => set({ neutral: e.target.checked })} />
            Neutral venue
          </label>
        )}
        {c.context && now && (
          <>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={inputs.turf ?? now.turf} onChange={(e) => own("turf", e.target.checked)} />
              Artificial turf
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={inputs.knockout ?? now.knockout} onChange={(e) => own("knockout", e.target.checked)} />
              Knockout match
            </label>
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
        <table className="small">
          <thead>
            <tr>
              <th>Expected goals</th>
              <th className="num">Home</th>
              <th className="num">Away</th>
            </tr>
          </thead>
          <tbody>
            {sc.steps.map((s, i) => {
              const b = sc.steps[i - 1];
              return (
                <tr key={s.key}>
                  <td>{STEP[s.key]}</td>
                  <td className="num">{b ? delta(s.home - b.home) : s.home.toFixed(2)}</td>
                  <td className="num">{b ? delta(s.away - b.away) : s.away.toFixed(2)}</td>
                </tr>
              );
            })}
            <tr className="font-semibold">
              <td>Total</td>
              <td className="num">{sc.model.lam_h.toFixed(2)}</td>
              <td className="num">{sc.model.lam_a.toFixed(2)}</td>
            </tr>
          </tbody>
        </table>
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
          <h3 className="mb-1">Saved</h3>
          <ul>
            {saved.data.map((x) => (
              <li key={x.id} className="flex items-baseline gap-3 border-t border-seat py-2">
                <button className="link min-w-0 flex-1 truncate text-left" onClick={() => setInputs(x.inputs)}>
                  {x.name}
                </button>
                <span className="small soft whitespace-nowrap">
                  {x.result.home.toFixed(2)} : {x.result.away.toFixed(2)}
                </span>
                <button className="link small" onClick={() => drop(x)} aria-label={`Delete ${x.name}`}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
