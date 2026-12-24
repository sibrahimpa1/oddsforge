"use client";

import Link from "next/link";
import { bookName, dayLabel, kickoff, MatchCard, matchHref, pct, pick, SIDES, signed, stage, time } from "@/lib/api";
import Icon from "./Icon";
import { useApp } from "./Providers";
import { Crest, Edge, ProbBar } from "./ui";

export function useLeg(
  m: MatchCard,
  { market, selection, line = null, price, book, prob, ev }: { market: string; selection: string; line?: number | null; price: number; book: string; prob?: number; ev?: number },
) {
  const { toggleLeg, inSlip } = useApp();
  const label = pick(market, selection, line, m.home.short, m.away.short);
  const matchLabel = `${m.home.short} v ${m.away.short}`;
  return {
    label,
    matchLabel,
    on: inSlip(m.id, market, selection, line),
    toggle: () =>
      toggleLeg({ match_id: m.id, market, selection, line, price, book, label, matchLabel, mode: m.status === "final" ? "replay" : "live", model_prob: prob, ev: ev ?? (prob === undefined ? undefined : prob * price - 1) }),
  };
}

export function Price({
  m,
  above,
  below,
  ...bet
}: {
  m: MatchCard;
  market: string;
  selection: string;
  line?: number | null;
  price: number;
  book: string;
  prob?: number;
  /** Where a push gives the stake back, the win probability alone does not give the return. */
  ev?: number;
  above?: string;
  below?: React.ReactNode;
}) {
  const leg = useLeg(m, bet);
  return (
    <button
      className={`price ${bet.book === "house" ? "house" : ""}`}
      disabled={!m.open}
      aria-pressed={leg.on}
      aria-label={`${leg.label}, ${leg.matchLabel}, ${bet.price.toFixed(2)}, ${bookName(bet.book)}`}
      title={bookName(bet.book)}
      onClick={leg.toggle}
    >
      {above && <span className="sub">{above}</span>}
      {bet.price.toFixed(2)}
      {below}
    </button>
  );
}

/** Under each price: where it moved by the close once that is known, before that the model's fair price. */
function Move({ m, s }: { m: MatchCard; s: "home" | "draw" | "away" }) {
  const q = m.prices_1x2[s]!;
  const moved = m.moved?.[s];
  if (moved != null) {
    const pts = Math.round(moved * 100);
    return (
      <span className={`move ${pts > 0 ? "text-good" : pts < 0 ? "text-bad" : "text-muted"}`} title="Move to the closing line">
        {pts !== 0 && <Icon name={pts > 0 ? "up" : "down"} size={12} />}
        {Math.abs(pts)} pts
      </span>
    );
  }
  if (!m.prediction || q.book === "house") return null;
  const fair = 1 / m.prediction.p[s];
  return <span className={`move ${q.price > fair ? "text-good" : "text-muted"}`}>fair {fair.toFixed(2)}</span>;
}

function Fixture({ m, dated }: { m: MatchCard; dated: boolean }) {
  const v = m.best_value;
  const when = [dated && dayLabel(m.kickoff), m.time_known && time(m.kickoff), stage(m.stage).split(", ").pop()].filter(Boolean).join(", ");
  return (
    <li className="card fixture">
      <div className="flex min-h-6 items-center justify-between gap-3 text-[12px] text-muted">
        <span className="truncate">{when}</span>
        {v && (
          <Edge v={v.ev}>
            {signed(v.ev)} {pick(v.market, v.selection, v.line, m.home.short, m.away.short)}
          </Edge>
        )}
      </div>
      <Link href={matchHref(m.id)} className="group grid gap-2.5" aria-label={`${m.home.short} ${m.score ? `${m.score.home} : ${m.score.away}` : "v"} ${m.away.short}`}>
        {(["home", "away"] as const).map((s) => (
          <span key={s} className="flex items-center gap-3">
            <Crest t={m[s]} size={32} />
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium group-hover:underline group-hover:underline-offset-4">{m[s].short}</span>
            {m.score ? (
              <span className={`text-[20px] font-semibold ${m.score[s] < m.score[s === "home" ? "away" : "home"] ? "text-muted" : ""}`}>{m.score[s]}</span>
            ) : (
              m.prediction && (
                <span className="text-[13px] text-muted">
                  <b className="text-[15px] text-ink">{(s === "home" ? m.prediction.xg_home : m.prediction.xg_away).toFixed(2)}</b> xG
                </span>
              )
            )}
          </span>
        ))}
      </Link>
      {m.prediction ? <ProbBar p={m.prediction.p} /> : <span className="text-[13px] text-muted">No prediction</span>}
      <div className="prices">
        {SIDES.map((s) => {
          const q = m.prices_1x2[s];
          return q ? (
            <Price
              key={s}
              m={m}
              market="1x2"
              selection={s}
              price={q.price}
              book={q.book}
              prob={m.prediction?.p[s]}
              above={s === "draw" ? "Draw" : m[s].short}
              below={<Move m={m} s={s} />}
            />
          ) : (
            <span key={s} className="grid place-items-center text-muted">
              –
            </span>
          );
        })}
      </div>
    </li>
  );
}

export default function Fixtures({ matches, dated = true }: { matches: MatchCard[]; dated?: boolean }) {
  return (
    <ul className="fixtures">
      {matches.map((m) => (
        <Fixture key={m.id} m={m} dated={dated} />
      ))}
    </ul>
  );
}

/** The one match that needs a look: the best price against the model, or the next kick-off. */
export function TopMatch({ m }: { m: MatchCard }) {
  const v = m.best_value;
  const leg = useLeg(m, v ? { ...v, prob: v.model_prob } : { market: "1x2", selection: "home", price: 0, book: "" });
  return (
    <section className="card hero flex flex-col">
      <span className="badge self-start">{v ? "Best edge" : "Next match"}</span>
      <h2 className="mt-3.5 text-[22px]! leading-tight">
        {m.home.short} v {m.away.short}
      </h2>
      <p className="mt-1">{kickoff(m)}</p>
      {v ? (
        <>
          <p className="mt-5">
            {leg.label}, {bookName(v.book)}
          </p>
          <p className="flex items-baseline gap-3">
            <span className="text-[38px] font-semibold leading-tight tracking-tight">{v.price.toFixed(2)}</span>
            <span>
              fair {v.fair_price?.toFixed(2)}, edge {signed(v.ev)}
            </span>
          </p>
        </>
      ) : (
        m.prediction && (
          <>
            <p className="mt-5">Expected goals</p>
            <p className="text-[38px] font-semibold leading-tight tracking-tight">
              {m.prediction.xg_home.toFixed(2)} : {m.prediction.xg_away.toFixed(2)}
            </p>
          </>
        )
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-5">
        {v && m.open && (
          <button className="btn" onClick={leg.toggle}>
            {leg.on ? "In your slip" : "Add to slip"}
          </button>
        )}
        <Link className={`btn ${v ? "ghost" : ""}`} href={matchHref(m.id)} aria-label={`Open ${leg.matchLabel}`}>
          Open <Icon name="right" size={16} />
        </Link>
      </div>
    </section>
  );
}
