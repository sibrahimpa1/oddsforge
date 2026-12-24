"use client";

import { useState } from "react";
import { delta, Team } from "@/lib/api";
import Page from "../Page";
import { Chip, Crest, Seg, State, useApi } from "../ui";

type Row = Team & { net: number; xg_for: number; xg_against: number };
type Key = "net" | "xg_for" | "xg_against";

/** Attack to the right, defence to the top: the best teams sit in the top right corner. */
function Field({ all, rows, on, setOn }: { all: Row[]; rows: Row[]; on: string | null; setOn: (id: string | null) => void }) {
  const range = (k: "xg_for" | "xg_against") => [Math.min(...all.map((r) => r[k])), Math.max(...all.map((r) => r[k]))];
  const [[x0, x1], [y0, y1]] = [range("xg_for"), range("xg_against")];
  const mean = (k: "xg_for" | "xg_against") => all.reduce((t, r) => t + r[k], 0) / all.length;
  const X = (v: number) => 5 + ((v - x0) / (x1 - x0)) * 90;
  const Y = (v: number) => 7 + ((v - y0) / (y1 - y0)) * 86;
  const active = rows.find((r) => r.id === on);
  return (
    <section className="card">
      <div className="card-head">
        <Chip icon="target">Attack and defence</Chip>
        <span className="end h-6 text-[13px]">
          {active && (
            <>
              <b>{active.name}</b> <span className="text-muted">scores {active.xg_for.toFixed(2)}, concedes {active.xg_against.toFixed(2)}</span>
            </>
          )}
        </span>
      </div>
      <div className="relative h-[390px] overflow-hidden rounded-2xl border border-line bg-well" onPointerLeave={() => setOn(null)}>
        <i className="absolute inset-y-0 right-0 bg-[radial-gradient(90%_90%_at_100%_0,rgb(251_146_60/0.22),transparent_70%)]" style={{ left: `${X(mean("xg_for"))}%`, bottom: `${100 - Y(mean("xg_against"))}%` }} />
        <i className="absolute inset-y-0 border-l border-dashed border-line2" style={{ left: `${X(mean("xg_for"))}%` }} />
        <i className="absolute inset-x-0 border-t border-dashed border-line2" style={{ top: `${Y(mean("xg_against"))}%` }} />
        {rows.map((r) => (
          <span
            key={r.id}
            className={`absolute -translate-1/2 rounded-full transition-[scale,opacity] ${on === r.id ? "z-10 scale-125 ring-2 ring-home" : on ? "opacity-50" : ""}`}
            style={{ left: `${X(r.xg_for)}%`, top: `${Y(r.xg_against)}%` }}
            title={r.name}
            onPointerEnter={() => setOn(r.id)}
          >
            <Crest t={r} size={32} />
          </span>
        ))}
        <span className="absolute bottom-2 right-3 text-[12px] text-muted">Scores more</span>
        <span className="absolute left-3 top-2 text-[12px] text-muted">Concedes less</span>
      </div>
    </section>
  );
}

export default function Teams() {
  const load = useApi<Row[]>("/api/ratings?league=MLS");
  const [conf, setConf] = useState<"all" | "East" | "West">("all");
  const [sort, setSort] = useState<Key>("net");
  const [on, setOn] = useState<string | null>(null);
  const all = load.data ?? [];
  const rows = all
    .filter((r) => conf === "all" || r.conference === conf)
    .sort((a, b) => (sort === "xg_against" ? a[sort] - b[sort] : b[sort] - a[sort]));
  const max = Math.max(...all.map((r) => Math.abs(r.net)), 0.01);
  const top = [...rows].sort((a, b) => b.net - a.net).slice(0, 5);
  const head = (k: Key, label: string) => (
    <th className="num" aria-sort={sort === k ? (k === "xg_against" ? "ascending" : "descending") : undefined}>
      <button className={sort === k ? "font-semibold text-accent" : "hover:text-ink"} onClick={() => setSort(k)}>
        {label}
      </button>
    </th>
  );
  return (
    <Page
      title="Team ratings"
      sub="Expected goals per match against an average MLS team at a neutral venue"
      actions={
        <Seg
          label="Conference"
          value={conf}
          onChange={setConf}
          options={[
            ["all", "All"],
            ["East", "East"],
            ["West", "West"],
          ]}
        />
      }
    >
      {!load.data || load.err ? <State load={load} what="ratings" height={420} /> : null}
      {load.data && (
        <>
          <div className="grid items-stretch gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <Field all={all} rows={rows} on={on} setOn={setOn} />
            <section className="card hero flex flex-col gap-5">
              <span className="badge self-start">Strongest</span>
              {top.map((r, i) => (
                <div key={r.id} className="flex items-center gap-3">
                  <Crest t={r} size={i ? 36 : 52} />
                  <span className="min-w-0 flex-1">
                    <span className={`block font-semibold leading-tight ${i ? "" : "text-[20px]"}`}>{r.short}</span>
                    <span className="text-[13px]">{r.conference}</span>
                  </span>
                  <span className={`font-semibold tracking-tight ${i ? "text-[18px]" : "text-[30px]"}`}>{delta(r.net)}</span>
                </div>
              ))}
            </section>
          </div>
          <section className="card flush fold">
            <div className="card-head">
              <Chip icon="teams">Ranking</Chip>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Team</th>
                  {head("xg_for", "Scores")}
                  {head("xg_against", "Concedes")}
                  <th className="wide-only w-[32%]">
                    <span className="sr-only">Net rating bar</span>
                  </th>
                  {head("net", "Net")}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id} onPointerEnter={() => setOn(r.id)} onPointerLeave={() => setOn(null)}>
                    <td className="py-2.5!">
                      <span className="flex items-center gap-3">
                        <span className="w-5 text-muted">{i + 1}</span>
                        <Crest t={r} size={34} />
                        <span className="min-w-0">
                          <b className="wide-only">{r.name}</b>
                          <b className="narrow-only">{r.short}</b>
                          <span className="sub">{r.conference}</span>
                        </span>
                      </span>
                    </td>
                    <td className="num">{r.xg_for.toFixed(2)}</td>
                    <td className="num">{r.xg_against.toFixed(2)}</td>
                    <td className="wide-only" aria-hidden>
                      <div className="relative h-2 rounded-full bg-lift">
                        <div
                          className="absolute h-2 rounded-full"
                          style={{
                            background: r.net >= 0 ? "linear-gradient(90deg, #ea580c, #fb923c)" : "var(--color-draw)",
                            left: r.net >= 0 ? "50%" : `${50 - (Math.abs(r.net) / max) * 50}%`,
                            width: `${(Math.abs(r.net) / max) * 50}%`,
                          }}
                        />
                      </div>
                    </td>
                    <td className="num font-semibold">{delta(r.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </Page>
  );
}
