"use client";

import Link from "next/link";
import { useState } from "react";
import { bookName, calendarDay, dateTime, dayLabel, MatchCard, Team, matchHref } from "@/lib/api";
import BetSlip from "../BetSlip";
import Board from "../Board";
import Fixtures from "../Fixtures";
import { Seg, State, useApi } from "../ui";

type Upcoming = {
  upcoming: MatchCard[];
  prices_from: string | null;
  recent_results: { id: number; kickoff: string; home: Team; away: Team; score: string }[];
};

export default function Matches() {
  const load = useApi<Upcoming>("/api/matches/upcoming");
  const [show, setShow] = useState<"all" | "edge">("all");
  const all = load.data?.upcoming ?? [];
  // the match with the best real price leads, otherwise the next one
  const top = [...all].sort((a, b) => (b.best_value?.ev ?? 0) - (a.best_value?.ev ?? 0))[0];
  const list = show === "edge" ? all.filter((m) => m.best_value) : all;
  const books = [...new Set(all.map((m) => m.prices_1x2.home?.book).filter((b) => b && b !== "house"))] as string[];
  return (
    <>
      <Board
        title="Matches"
        left={{ name: top?.home.short ?? "Home", value: top?.prediction?.xg_home.toFixed(2) ?? "–" }}
        right={{ name: top?.away.short ?? "Away", value: top?.prediction?.xg_away.toFixed(2) ?? "–" }}
      >
        {top ? (
          <>
            Expected goals, {dateTime(top.kickoff)}{" "}
            <Link href={matchHref(top.id)} className="link ml-2">
              Open match
            </Link>
          </>
        ) : (
          "Expected goals"
        )}
      </Board>
      <main id="main" className="wrap with-slip pt-6">
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Seg
              label="Show"
              value={show}
              onChange={setShow}
              options={[
                ["all", "All matches"],
                ["edge", "With an edge"],
              ]}
            />
            {all.length > 0 && (
              <span className="small soft">
                {books.length > 0 && `Filled prices: ${books.map(bookName).join(", ")}. `}Outlined: house price.
                {load.data?.prices_from && ` Prices from ${calendarDay(load.data.prices_from.slice(0, 10))}.`}
              </span>
            )}
          </div>
          <State load={load} what="matches" />
          {load.data && list.length === 0 && (
            <p className="py-6">
              {show === "edge" && all.length ? "No price is better than the model's right now." : "No upcoming fixtures."}{" "}
              <Link className="link" href="/replay">
                Replay a past matchday
              </Link>
            </p>
          )}
          <Fixtures matches={list} />
          {load.data && load.data.recent_results.length > 0 && (
            <section>
              <h2 className="mb-2 mt-8">Latest results</h2>
              <ul className="grid gap-x-10 sm:grid-cols-2">
                {load.data.recent_results.map((r) => (
                  <li key={r.id} className="flex justify-between gap-4 border-t border-seat py-2">
                    <Link href={matchHref(r.id)} className="hover:underline">
                      {r.home.short} <b className="font-semibold">{r.score.replace("-", " : ")}</b> {r.away.short}
                    </Link>
                    <span className="soft small">{dayLabel(r.kickoff)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <BetSlip />
      </main>
    </>
  );
}
