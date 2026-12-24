"use client";

import { Fragment, useState } from "react";
import { calendarDay, pct, post, signed } from "@/lib/api";
import { Chip, Crest } from "../../ui";
import type { Detail } from "../Match";

const FACTOR: Record<string, string> = {
  is_home: "Home side",
  rest_own: "Own rest",
  rest_opp: "Opponent's rest",
  travel_km: "Travel",
  tz_shift: "Time zones",
  venue_altitude: "Altitude",
  altitude_unaccustomed: "Not used to altitude",
  venue_turf: "Artificial turf",
  own_home_turf: "Plays home games on turf",
  knockout: "Knockout match",
  season_progress: "Time of season",
  games_last_10d_own: "Own recent matches",
  games_last_10d_opp: "Opponent's recent matches",
  midweek: "Midweek",
  cross_conference: "Other conference",
};

function Scores({ m, model }: { m: Detail; model: any }) {
  const grid: number[][] = model.ladder.matrix;
  const max = Math.max(...grid.flat());
  return (
    <section className="card">
      <div className="card-head">
        <Chip icon="target">Correct score</Chip>
        <span className="end text-[12px] text-muted">
          {m.home.short} down, {m.away.short} across
        </span>
      </div>
      <div className="grid gap-1 text-center text-[13px]" style={{ gridTemplateColumns: `20px repeat(${grid[0].length}, minmax(0, 1fr))` }}>
        <span />
        {grid[0].map((_, j) => (
          <span key={j} className="text-[12px] text-muted">
            {j}
          </span>
        ))}
        {grid.map((row, i) => (
          <Fragment key={i}>
            <span className="self-center text-[12px] text-muted">{i}</span>
            {row.map((x, j) => {
              const s = x / max;
              const light = s < 0.6; // two ramps with a gap, so the figures stay readable on every cell
              return (
                <span
                  key={j}
                  title={`${i} : ${j}, ${pct(x, 1)}`}
                  className="grid h-10 place-items-center rounded-lg"
                  style={{
                    background: `color-mix(in oklab, ${light ? "#c2410c" : "var(--color-home)"} ${Math.round(light ? s * 100 : s * 50 + 50)}%, var(--color-well))`,
                    color: light ? "var(--color-ink)" : "#1b0c03",
                  }}
                >
                  {x < 0.0005 ? "" : (x * 100).toFixed(1)}
                </span>
              );
            })}
          </Fragment>
        ))}
      </div>
    </section>
  );
}

const RESULT: Record<string, string> = { W: "good", L: "bad", D: "" };

function Form({ m, side }: { m: Detail; side: "home" | "away" }) {
  return (
    <section className="card flush fold">
      <div className="card-head">
        <Crest t={m[side]} size={30} />
        <h2>{m[side].short}, last matches</h2>
      </div>
      <ul className="list">
        {m.form[side].map((f, i) => (
          <li key={i}>
            <span className={`badge w-8 justify-center px-0! ${RESULT[f.result]}`}>{f.result}</span>
            <span className="min-w-0 flex-1 truncate">
              {f.venue === "H" ? "v" : "at"} {f.opponent}
            </span>
            {f.xgf != null && (
              <span className="text-[12px] text-muted">
                {f.xgf.toFixed(1)} : {f.xga.toFixed(1)} xG
              </span>
            )}
            <b className="w-10 text-right">
              {f.gf} : {f.ga}
            </b>
          </li>
        ))}
        {!m.form[side].length && <li className="text-muted">No earlier matches</li>}
      </ul>
    </section>
  );
}

export default function Background({ m, model, absent }: { m: Detail; model: any; absent: string[] }) {
  const [note, setNote] = useState<{ source: string; model: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const effects = Object.entries(model.context as Record<string, any>)
    .map(([k, v]) => ({ k, home: Math.exp(v.home) - 1, away: Math.exp(v.away) - 1 }))
    .filter((x) => Math.max(Math.abs(x.home), Math.abs(x.away)) >= 0.005)
    .sort((a, b) => Math.max(Math.abs(b.home), Math.abs(b.away)) - Math.max(Math.abs(a.home), Math.abs(a.away)));
  const write = async () => {
    setBusy(true);
    setErr(null);
    try {
      setNote(await post(`/api/matches/${m.id}/analysis`, { absent }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const l = model.ladder;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Scores m={m} model={model} />
      <section className="card flush">
        <div className="card-head">
          <Chip icon="layers">Other markets</Chip>
        </div>
        <ul className="list">
          {[
            ["Both teams score", l.btts.yes],
            [`${m.home.short} or draw`, l.double_chance["1X"]],
            [`${m.away.short} or draw`, l.double_chance.X2],
            [`${m.home.short}, draw no bet`, l.dnb.home],
            [`${m.away.short}, draw no bet`, l.dnb.away],
          ].map(([k, v]) => (
            <li key={k}>
              <span className="min-w-0 flex-1">{k}</span>
              <span className="h-1.5 w-20 overflow-hidden rounded-full bg-lift" aria-hidden>
                <i className="block h-full rounded-full bg-home" style={{ width: pct(v) }} />
              </span>
              <b className="w-10 text-right">{pct(v)}</b>
              <span className="w-10 text-right text-muted">{(1 / v).toFixed(2)}</span>
            </li>
          ))}
        </ul>
      </section>
      <Form m={m} side="home" />
      <Form m={m} side="away" />
      {m.h2h.length > 0 && (
        <section className="card flush">
          <div className="card-head">
            <Chip icon="replay">Head to head</Chip>
          </div>
          <ul className="list">
            {m.h2h.map((h, i) => (
              <li key={i}>
                <span className="min-w-0 flex-1">
                  {h.home} <b className="px-1">{h.score.replace("-", " : ")}</b> {h.away}
                </span>
                <span className="text-[12px] text-muted">{calendarDay(h.date)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {effects.length > 0 && (
        <section className="card flush fold">
          <div className="card-head">
            <Chip icon="trend">Effect on goals</Chip>
          </div>
          <table>
            <thead>
              <tr>
                <th>Factor</th>
                <th className="num">{m.home.short}</th>
                <th className="num">{m.away.short}</th>
              </tr>
            </thead>
            <tbody>
              {effects.map((e) => (
                <tr key={e.k}>
                  <td>{FACTOR[e.k] ?? e.k}</td>
                  <td className="num">{signed(e.home)}</td>
                  <td className="num">{signed(e.away)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <section className="card">
        <div className="card-head mb-3!">
          <Chip icon="note">Match note</Chip>
          {note && note.source !== "claude" && <span className="badge end">Sample note, filled in from a template</span>}
        </div>
        {note ? (
          <div className="max-w-prose whitespace-pre-line leading-relaxed">{note.text}</div>
        ) : (
          <button className="btn" onClick={write} disabled={busy}>
            {busy ? "Writing" : "Write a note"}
          </button>
        )}
        <p role="alert" className="mt-2 text-bad empty:hidden">
          {err}
        </p>
      </section>
    </div>
  );
}
