"use client";

import { Fragment, useState } from "react";
import { calendarDay, pct, post, signed } from "@/lib/api";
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
    <section>
      <h2 className="mb-3">Correct score</h2>
      <div className="scroll">
        <table className="w-auto text-[13px]">
          <caption className="soft mb-2 text-left">
            {m.home.short} down, {m.away.short} across
          </caption>
          <thead>
            <tr>
              <th aria-label={`${m.home.short} goals`} />
              {grid[0].map((_, j) => (
                <th key={j} className="text-center">
                  {j}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, i) => (
              <tr key={i}>
                <th scope="row" className="pr-3">
                  {i}
                </th>
                {row.map((x, j) => {
                  const s = x / max;
                  const light = s < 0.6; // two ramps with a gap, so the figures stay readable on every cell
                  return (
                    <td
                      key={j}
                      className="min-w-11 px-1 text-center"
                      style={{
                        border: "1px solid var(--color-night)",
                        background: `color-mix(in oklab, var(--color-board) ${Math.round(light ? s * 75 : s * 50 + 50)}%, var(--color-stand))`,
                        color: light ? "var(--color-ink)" : "var(--color-night)",
                      }}
                    >
                      {x < 0.0005 ? "" : (x * 100).toFixed(1)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Form({ m }: { m: Detail }) {
  return (
    <section>
      <h2 className="mb-3">Last matches</h2>
      <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {(["home", "away"] as const).map((s) => (
          <table key={s}>
            <thead>
              <tr>
                <th>{m[s].short}</th>
                <th className="num">Score</th>
                <th className="num">xG</th>
              </tr>
            </thead>
            <tbody>
              {m.form[s].map((f, i) => (
                <tr key={i}>
                  <td>
                    {f.venue === "H" ? "v" : "at"} {f.opponent}
                  </td>
                  <td className={`num ${f.result === "W" ? "font-semibold" : ""}`}>
                    {f.gf} : {f.ga}
                  </td>
                  <td className="num soft">{f.xgf != null ? `${f.xgf.toFixed(1)} : ${f.xga.toFixed(1)}` : "–"}</td>
                </tr>
              ))}
              {!m.form[s].length && (
                <tr>
                  <td colSpan={3} className="soft">
                    No earlier matches
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ))}
      </div>
      {m.h2h.length > 0 && (
        <>
          <h3 className="mb-1 mt-6">Head to head</h3>
          <ul>
            {m.h2h.map((h, i) => (
              <li key={i} className="flex justify-between gap-4 border-t border-seat py-2">
                <span>
                  {h.home} <b className="font-semibold">{h.score.replace("-", " : ")}</b> {h.away}
                </span>
                <span className="soft small">{calendarDay(h.date)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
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
    <div className="grid gap-x-12 gap-y-10 xl:grid-cols-2">
      <Scores m={m} model={model} />
      <section>
        <h2 className="mb-3">Other markets</h2>
        <table>
          <tbody>
            {[
              ["Both teams score", l.btts.yes],
              [`${m.home.short} or draw`, l.double_chance["1X"]],
              [`${m.away.short} or draw`, l.double_chance.X2],
              [`${m.home.short}, draw no bet`, l.dnb.home],
              [`${m.away.short}, draw no bet`, l.dnb.away],
            ].map(([k, v]) => (
              <tr key={k}>
                <td>{k}</td>
                <td className="num font-semibold">{pct(v)}</td>
                <td className="num">{(1 / v).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div className="xl:col-span-2">
        <Form m={m} />
      </div>
      {effects.length > 0 && (
        <section>
          <h2 className="mb-3">Effect on goals</h2>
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
      <section>
        <h2 className="mb-3">Match note</h2>
        {note ? (
          <Fragment>
            {note.source !== "claude" && <p className="small soft mb-2">Sample note, filled in from a template</p>}
            <div className="max-w-prose whitespace-pre-line">{note.text}</div>
          </Fragment>
        ) : (
          <button className="btn" onClick={write} disabled={busy}>
            {busy ? "Writing" : "Write a note"}
          </button>
        )}
        <p role="alert" className="mt-2 text-down empty:hidden">
          {err}
        </p>
      </section>
    </div>
  );
}
