"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { calendarDay, MatchCard, money, post } from "@/lib/api";
import BetSlip from "../BetSlip";
import Fixtures from "../Fixtures";
import Icon from "../Icon";
import Page from "../Page";
import { useApp } from "../Providers";
import { Pick, Seg, State, useApi } from "../ui";

type Day = { day: string; matches: number; revealed: boolean };
type League = "MLS" | "EPL";

export default function Replay() {
  const { me, ready, refreshMe, withPlayer, notify, slip, clearSlip } = useApp();
  const [league, setLeague] = useState<League>("MLS");
  const [season, setSeason] = useState("");
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);

  const seasons = useApi<{ season: string; matches: number }[]>(`/api/replay/seasons?league=${league}`);
  const known = seasons.data?.some((s) => s.season === season);
  useEffect(() => {
    if (seasons.data && !known) setSeason((seasons.data[1] ?? seasons.data[0])?.season ?? "");
  }, [seasons.data, known]);

  const days = useApi<Day[]>(
    ready && known ? `/api/replay/matchdays?league=${league}&season=${encodeURIComponent(season)}` : null,
    me?.name,
  );
  const list = days.data ?? [];
  const at = list.findIndex((d) => d.day === day);
  useEffect(() => {
    if (list.length && at < 0) setDay((list.find((d) => !d.revealed && d.matches >= 4) ?? list[0]).day);
  }, [list, at]);

  const load = useApi<{ matches: MatchCard[]; revealed: boolean; price: "open" | "close" | null; league: League; day: string }>(
    ready && at >= 0 ? `/api/replay/day?league=${league}&day=${day}` : null,
    me?.name,
  );
  const shown = load.err ? null : load.data;
  // while the next day loads the previous one stays on screen, but it can't be kicked off
  const here = shown?.day === day && shown.league === league;
  const revealed = !!shown?.revealed;
  const goals = shown?.matches.reduce(
    (a, m) => {
      a.home += revealed ? (m.score?.home ?? 0) : (m.prediction?.xg_home ?? 0);
      a.away += revealed ? (m.score?.away ?? 0) : (m.prediction?.xg_away ?? 0);
      return a;
    },
    { home: 0, away: 0 },
  );

  const kickOff = async () => {
    setBusy(true);
    try {
      const before = me?.bankroll;
      const r = await post<{ settled_bets: number[]; bankroll: number }>("/api/replay/kickoff", { league, day });
      if (slip[0]?.mode === "replay") clearSlip();
      await refreshMe();
      days.reload();
      load.reload();
      const n = r.settled_bets.length;
      notify(n ? `${n} ${n === 1 ? "bet" : "bets"} settled, bankroll ${money(before)} to ${money(r.bankroll)}` : "Scores are in");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const next = list.slice(at + 1).find((d) => !d.revealed);

  const move = (d?: Day) => d && setDay(d.day);
  const busiest = Math.max(...list.map((d) => d.matches), 1);

  return (
    <Page
      title="Replay a matchday"
      actions={
        <Seg
          label="League"
          value={league}
          onChange={(l) => {
            setLeague(l);
            setDay("");
            setSeason("");
          }}
          options={[
            ["MLS", "MLS"],
            ["EPL", "Premier League"],
          ]}
        />
      }
    >
      <div className="with-slip">
        <div className="grid min-w-0 gap-5">
          <section className="card grid gap-4">
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[140px_minmax(0,1fr)_auto]">
              <Pick
                label="Season"
                value={season}
                onChange={(v) => {
                  setSeason(v);
                  setDay("");
                }}
              >
                {(seasons.data ?? []).map((s) => (
                  <option key={s.season}>{s.season}</option>
                ))}
              </Pick>
              <div className="flex justify-end gap-2 sm:order-3">
                <button className="btn icon" aria-label="Previous matchday" disabled={at <= 0} onClick={() => move(list[at - 1])}>
                  <Icon name="prev" />
                </button>
                <button className="btn icon" aria-label="Next matchday" disabled={at < 0 || at >= list.length - 1} onClick={() => move(list[at + 1])}>
                  <Icon name="next" />
                </button>
              </div>
              <div className="max-sm:col-span-2">
                <Pick label="Matchday" value={day} onChange={setDay}>
                  {list.map((d) => (
                    <option key={d.day} value={d.day}>
                      {calendarDay(d.day)}, {d.matches} {d.matches === 1 ? "match" : "matches"}
                      {d.revealed ? ", played" : ""}
                    </option>
                  ))}
                </Pick>
              </div>
            </div>
            {/* the season at a glance; the select above does the same with a keyboard */}
            <div className="flex h-14 items-end gap-px" aria-hidden>
              {list.map((d) => (
                <span key={d.day} title={`${calendarDay(d.day)}, ${d.matches}`} className="group flex h-full flex-1 cursor-pointer items-end" onClick={() => setDay(d.day)}>
                  <i
                    className={`block w-full rounded-t-[3px] transition-colors ${d.day === day ? "bg-home" : d.revealed ? "bg-[#9a4a1c]" : "bg-[#38425a] group-hover:bg-draw"}`}
                    style={{ height: `${Math.max((d.matches / busiest) * 100, 10)}%` }}
                  />
                </span>
              ))}
            </div>
          </section>
          {!shown || seasons.err || days.err ? <State load={seasons.err ? seasons : days.err ? days : load} what="the matchday" height={420} /> : null}
          {shown && goals && (
            <>
              <section className="card hero flex flex-wrap items-center gap-x-10 gap-y-4">
                <div className="min-w-[180px] flex-1">
                  <div>{shown.matches.length === 1 ? "1 match" : `${shown.matches.length} matches`}</div>
                  <h2 className="text-[22px]!">{calendarDay(shown.day)}</h2>
                </div>
                <div className="flex gap-8">
                  {(["home", "away"] as const).map((s) => (
                    <div key={s}>
                      <div className="text-[13px]">
                        {s === "home" ? "Home" : "Away"} {revealed ? "goals" : "xG"}
                      </div>
                      <div className="text-[28px] font-semibold leading-tight">{goals[s].toFixed(revealed ? 0 : 1)}</div>
                    </div>
                  ))}
                </div>
                {revealed && here ? (
                  <div className="flex flex-wrap gap-2">
                    {!!me?.replay.settled && (
                      <Link className="btn ghost" href="/bets">
                        My bets
                      </Link>
                    )}
                    {next && (
                      <button className="btn" onClick={() => move(next)}>
                        Next unplayed <Icon name="right" size={16} />
                      </button>
                    )}
                  </div>
                ) : (
                  <button className="btn" disabled={busy || !here} onClick={() => withPlayer(kickOff)}>
                    <Icon name="play" size={16} /> {busy ? "Playing" : "Kick off"}
                  </button>
                )}
              </section>
              <Fixtures matches={shown.matches} dated={false} />
              <p className="text-[12px] text-muted">{shown.price === "open" ? "Opening" : "Closing"} prices, market average. The model only knew earlier matches.</p>
            </>
          )}
        </div>
        <BetSlip />
      </div>
    </Page>
  );
}
