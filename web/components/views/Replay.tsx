"use client";

import { useEffect, useState } from "react";
import { calendarDay, MatchCard, money, post } from "@/lib/api";
import BetSlip from "../BetSlip";
import Board from "../Board";
import Fixtures from "../Fixtures";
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

  const load = useApi<{ matches: MatchCard[]; revealed: boolean; price: "open" | "close" | null; day: string }>(
    ready && at >= 0 ? `/api/replay/day?league=${league}&day=${day}` : null,
    me?.name,
  );
  const shown = load.data;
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

  return (
    <>
      <Board
        title="Replay a matchday"
        left={{ name: "Home teams", value: goals ? goals.home.toFixed(revealed ? 0 : 1) : "–" }}
        right={{ name: "Away teams", value: goals ? goals.away.toFixed(revealed ? 0 : 1) : "–" }}
      >
        {shown && `${revealed ? "Goals scored" : "Expected goals"}, ${calendarDay(shown.day)}`}
      </Board>
      <main id="main" className="wrap with-slip pt-6">
        <div>
          <div className="mb-6 flex flex-wrap items-end gap-4">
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
            <Pick label="Matchday" value={day} onChange={setDay}>
              {list.map((d) => (
                <option key={d.day} value={d.day}>
                  {calendarDay(d.day)}, {d.matches} {d.matches === 1 ? "match" : "matches"}
                  {d.revealed ? ", played" : ""}
                </option>
              ))}
            </Pick>
            <div className="flex gap-2">
              <button className="btn" disabled={at <= 0} onClick={() => setDay(list[at - 1].day)}>
                Previous
              </button>
              <button className="btn" disabled={at < 0 || at >= list.length - 1} onClick={() => setDay(list[at + 1].day)}>
                Next
              </button>
            </div>
            <div className="ml-auto max-[760px]:ml-0">
              {revealed ? (
                next && (
                  <button className="btn go" onClick={() => setDay(next.day)}>
                    Next unplayed
                  </button>
                )
              ) : (
                <button className="btn go" disabled={busy || !shown} onClick={() => withPlayer(kickOff)}>
                  {busy ? "Playing" : "Kick off"}
                </button>
              )}
            </div>
          </div>
          <State load={seasons.err ? seasons : days.err ? days : load} what="the matchday" />
          {shown && (
            <>
              <Fixtures matches={shown.matches} byDay={false} />
              <p className="small soft">
                {shown.price === "open" ? "Opening prices, market average." : "Closing prices, market average."} The model only knew earlier
                matches.
              </p>
            </>
          )}
        </div>
        <BetSlip />
      </main>
    </>
  );
}
