"use client";

import Link from "next/link";
import { useState } from "react";
import { bookName, calendarDay, dayLabel, MatchCard, matchHref, Team } from "@/lib/api";
import BetSlip from "../BetSlip";
import { Legend } from "../Plot";
import Fixtures, { TopMatch } from "../Fixtures";
import Icon from "../Icon";
import Page from "../Page";
import { Chip, Crest, Empty, Seg, SIDE_COLOR, State, useApi } from "../ui";
import WinChart, { Timeline } from "../WinChart";

type Result = { id: number; kickoff: string; home: Team; away: Team; score: string };
type Upcoming = { upcoming: MatchCard[]; prices_from: string | null; recent_results: Result[] };

function Chances({ r }: { r: Result }) {
  const load = useApi<{ timeline: Timeline | null }>(`/api/matches/${r.id}/inplay?minute=0`);
  const tl = load.data?.timeline;
  if (load.err) return <State load={load} what="the match" />;
  if (tl) return <WinChart tl={tl} home={r.home} away={r.away} height={218} />;
  return load.data && <p className="text-muted">No minute-by-minute data</p>;
}

/** The latest matches, one at a time, with how their odds moved. */
function Latest({ results }: { results: Result[] }) {
  const [at, setAt] = useState(0);
  const r = results[at];
  const [home, away] = r.score.split("-");
  return (
    <section className="card flex flex-col">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] text-muted">Win chance, {dayLabel(r.kickoff)}</div>
          <Link href={matchHref(r.id)} className="mt-1 flex items-center gap-x-2.5 text-[18px] font-semibold tracking-tight hover:underline hover:underline-offset-4">
            <span className="flex shrink-0 gap-1">
              <Crest t={r.home} size={28} />
              <Crest t={r.away} size={28} />
            </span>
            {r.home.short} {home} : {away} {r.away.short}
          </Link>
        </div>
        <button className="btn sm icon" aria-label="Previous result" disabled={at === 0} onClick={() => setAt(at - 1)}>
          <Icon name="prev" size={16} />
        </button>
        <button className="btn sm icon" aria-label="Next result" disabled={at === results.length - 1} onClick={() => setAt(at + 1)}>
          <Icon name="next" size={16} />
        </button>
      </div>
      <div className="my-3 min-h-[218px]">
        <Chances key={r.id} r={r} />
      </div>
      <Legend
        items={[
          [r.home.short, SIDE_COLOR.home],
          ["Draw", SIDE_COLOR.draw],
          [r.away.short, SIDE_COLOR.away],
        ]}
      />
    </section>
  );
}

export default function Matches() {
  const load = useApi<Upcoming>("/api/matches/upcoming");
  const [show, setShow] = useState<"all" | "edge">("all");
  const all = load.data?.upcoming ?? [];
  const results = load.data?.recent_results ?? [];
  // the match with the best real price leads, otherwise the next one
  const top = [...all].sort((a, b) => (b.best_value?.ev ?? 0) - (a.best_value?.ev ?? 0))[0];
  const list = show === "edge" ? all.filter((m) => m.best_value) : all;
  const books = [...new Set(all.map((m) => m.prices_1x2.home?.book).filter((b) => b && b !== "house"))] as string[];
  const from = load.data?.prices_from;
  return (
    <Page
      title="Matches"
      sub={
        all.length > 0 && (
          <>
            {all.length} upcoming{books.length > 0 && `, ${books.map(bookName).join(" and ")} prices`}
            {from && ` from ${calendarDay(from.slice(0, 10))}`}
          </>
        )
      }
      actions={
        <Seg
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            ["all", "All matches"],
            ["edge", "With an edge"],
          ]}
        />
      }
    >
      <div className="with-slip">
        <div className="grid min-w-0 gap-6">
          {!load.data && <State load={load} what="matches" height={340} />}
          {(top || results.length > 0) && (
            <div className="grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]">
              {top && <TopMatch m={top} />}
              {results.length > 0 && <Latest results={results} />}
            </div>
          )}
          {load.data && list.length === 0 && (
            <Empty icon="matches" title={show === "edge" && all.length ? "No price beats the model right now" : "No upcoming matches"}>
              <Link className="btn" href="/replay">
                Replay a past matchday
              </Link>
            </Empty>
          )}
          <Fixtures matches={list} />
          {results.length > 0 && (
            <section className="card flush">
              <div className="card-head">
                <Chip icon="clock">Latest results</Chip>
              </div>
              <ul className="list">
                {results.map((r) => (
                  <li key={r.id} className="relative transition-colors hover:bg-[rgb(255_255_255/0.025)]">
                    <Crest t={r.home} size={30} />
                    <Link href={matchHref(r.id)} className="min-w-0 flex-1 truncate after:absolute after:inset-0">
                      {r.home.short} <b className="px-1">{r.score.replace("-", " : ")}</b> {r.away.short}
                    </Link>
                    <span className="text-[12px] text-muted">{dayLabel(r.kickoff)}</span>
                    <Icon name="next" size={16} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <BetSlip />
      </div>
    </Page>
  );
}
