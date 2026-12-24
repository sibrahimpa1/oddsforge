"use client";

import Link from "next/link";
import { bookName, dayLabel, MatchCard, pick, SIDES, signed, stage, time, matchHref } from "@/lib/api";
import { useApp } from "./Providers";
import { ProbBar } from "./ui";

export function Price({
  m,
  market,
  selection,
  line = null,
  price,
  book,
  prob,
}: {
  m: MatchCard;
  market: string;
  selection: string;
  line?: number | null;
  price: number;
  book: string;
  prob?: number;
}) {
  const { toggleLeg, inSlip } = useApp();
  const label = pick(market, selection, line, m.home.short, m.away.short);
  const matchLabel = `${m.home.short} v ${m.away.short}`;
  return (
    <button
      className={`price ${book === "house" ? "house" : ""}`}
      disabled={!m.open}
      aria-pressed={inSlip(m.id, market, selection, line)}
      aria-label={`${label}, ${matchLabel}, ${price.toFixed(2)}, ${bookName(book)}`}
      title={bookName(book)}
      onClick={() =>
        toggleLeg({
          match_id: m.id,
          market,
          selection,
          line,
          price,
          book,
          label,
          matchLabel,
          mode: m.status === "final" ? "replay" : "live",
          model_prob: prob,
        })
      }
    >
      {price.toFixed(2)}
    </button>
  );
}

function Fixture({ m }: { m: MatchCard }) {
  const v = m.best_value;
  return (
    <li className="fixture">
      <span className="when soft">{time(m.kickoff)}</span>
      <div className="teams">
        <Link href={matchHref(m.id)} className="font-semibold">
          {m.home.short} <span className="soft font-normal">{m.score ? `${m.score.home} : ${m.score.away}` : "v"}</span> {m.away.short}
        </Link>
        {m.stage && stage(m.stage) && <div className="small soft">{stage(m.stage)}</div>}
      </div>
      {m.prediction ? <ProbBar p={m.prediction.p} /> : <span className="soft small">No prediction</span>}
      <div className="prices">
        {SIDES.map((s) => {
          const q = m.prices_1x2[s];
          return q ? (
            <Price key={s} m={m} market="1x2" selection={s} price={q.price} book={q.book} prob={m.prediction?.p[s]} />
          ) : (
            <span key={s} className="soft text-center">
              –
            </span>
          );
        })}
      </div>
      <div className="edge num small">
        {v && (
          <>
            <b className="text-up text-[15px] font-semibold">{signed(v.ev)}</b>{" "}
            <span className="block max-[760px]:inline">{pick(v.market, v.selection, v.line, m.home.short, m.away.short)}</span>
          </>
        )}
      </div>
    </li>
  );
}

export default function Fixtures({ matches, byDay = true }: { matches: MatchCard[]; byDay?: boolean }) {
  const days = new Map<string, MatchCard[]>();
  for (const m of matches) {
    const k = byDay ? dayLabel(m.kickoff) : "";
    days.set(k, [...(days.get(k) ?? []), m]);
  }
  return (
    <div>
      <div className="fixture head" aria-hidden>
        <span />
        <span />
        <span className="flex justify-between">
          <span>Home</span>
          <span>Draw</span>
          <span>Away</span>
        </span>
        <span className="prices text-center">
          <span>1</span>
          <span>X</span>
          <span>2</span>
        </span>
        <span className="num">Edge</span>
      </div>
      {[...days].map(([d, ms]) => (
        <section key={d} className="mb-6">
          {d && <h2 className="mb-2">{d}</h2>}
          <ul>
            {ms.map((m) => (
              <Fixture key={m.id} m={m} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
